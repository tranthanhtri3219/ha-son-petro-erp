import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import {
  getStagingConfig,
  createStagingAnonClient,
  createStagingAdminClient,
} from './stagingClient.mjs';

const require = createRequire(import.meta.url);
const WORKSPACE = path.resolve(process.cwd());
const importApp = (relPath) => import(pathToFileURL(path.join(WORKSPACE, relPath)).href);

/**
 * Tạo giả lập localStorage/sessionStorage tương thích chuẩn DOM cho kiểm thử Node.js.
 */
function installMockWebStorage() {
  const createStore = () => {
    const map = new Map();
    let failWrite = false;
    return {
      setFailWrite(v) {
        failWrite = Boolean(v);
      },
      get length() {
        return map.size;
      },
      key(i) {
        return Array.from(map.keys())[i] ?? null;
      },
      getItem(k) {
        return map.has(k) ? map.get(k) : null;
      },
      setItem(k, v) {
        if (failWrite) throw new Error('QuotaExceededError: Mock Audit storage failure');
        map.set(String(k), String(v));
      },
      removeItem(k) {
        map.delete(k);
      },
      clear() {
        map.clear();
      },
    };
  };
  const ls = createStore();
  const ss = createStore();
  globalThis.window = { localStorage: ls, sessionStorage: ss };
  globalThis.localStorage = ls;
  globalThis.sessionStorage = ss;
  return { ls, ss };
}

/**
 * Biên dịch thực tế một file JSX qua esbuild vào temp dir để kiểm thử trong Node.
 */
async function importJsxViaEsbuild(relPath) {
  const esbuildPath = path.join(WORKSPACE, 'node_modules/esbuild/lib/main.js');
  const esbuild = await import(pathToFileURL(esbuildPath).href);
  const tempOut = path.join(os.tmpdir(), `hsp_test_${path.basename(relPath, '.jsx')}_${Date.now()}.cjs`);
  try {
    const res = await esbuild.build({
      entryPoints: [path.join(WORKSPACE, relPath)],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      jsx: 'transform',
      outfile: tempOut,
      write: true,
    });
    assert.equal(res.errors.length, 0);
    delete require.cache[tempOut];
    return require(tempOut);
  } finally {
    if (fs.existsSync(tempOut)) {
      try { fs.unlinkSync(tempOut); } catch { /* ignore */ }
    }
  }
}

/**
 * Contract Engine phản ánh các Trigger & RLS từ:
 * - supabase/migrations/001_core_schema.sql
 * - supabase/migrations/002_ledger_integrity_rpc.sql
 * - supabase/migrations/003_rls_audit_storage.sql
 */
class PostgresSecurityContractSimulator {
  constructor() {
    this.companies = [
      { id: 'comp-a', allow_single_owner_self_approval: false },
      { id: 'comp-b', allow_single_owner_self_approval: false },
    ];
    this.userProfiles = [
      { id: 'u-dir', company_id: 'comp-a', station_id: null, role: 'DIRECTOR', allowed_station_ids: ['CH01', 'CH02'], is_active: true },
      { id: 'u-acc', company_id: 'comp-a', station_id: null, role: 'ACCOUNTANT', allowed_station_ids: ['CH01', 'CH02'], is_active: true },
      { id: 'u-mgr1', company_id: 'comp-a', station_id: 'CH01', role: 'STATION_MGR', allowed_station_ids: ['CH01'], is_active: true },
      { id: 'u-sales', company_id: 'comp-a', station_id: 'CH01', role: 'SALES', allowed_station_ids: ['CH01'], is_active: true },
      { id: 'u-compb', company_id: 'comp-b', station_id: 'B01', role: 'DIRECTOR', allowed_station_ids: ['B01'], is_active: true },
    ];
    this.vouchers = [
      { id: 'v-ch01', company_id: 'comp-a', station_id: 'CH01', voucher_no: 'PT-CH01-01', voucher_type: 'PT', voucher_date: '2026-11-10', cash_account: '1111-CH01', total_amount: 1000000, status: 'POSTED', version: 1, idempotency_key: 'init-1' },
      { id: 'v-ch02', company_id: 'comp-a', station_id: 'CH02', voucher_no: 'PT-CH02-01', voucher_type: 'PT', voucher_date: '2026-11-10', cash_account: '1111-CH02', total_amount: 2000000, status: 'POSTED', version: 1, idempotency_key: 'init-2' },
      { id: 'v-vp', company_id: 'comp-a', station_id: 'VP', voucher_no: 'PC-VP-01', voucher_type: 'PC', voucher_date: '2026-11-10', cash_account: '1111-VP', total_amount: 5000000, status: 'POSTED', version: 1, idempotency_key: 'init-3' },
      { id: 'v-loan', company_id: 'comp-a', station_id: 'VP', voucher_no: 'UNC-341-01', voucher_type: 'UNC', voucher_date: '2026-11-10', cash_account: '341', total_amount: 90000000, status: 'POSTED', version: 1, idempotency_key: 'init-4' },
      { id: 'v-compb', company_id: 'comp-b', station_id: 'B01', voucher_no: 'PT-B-01', voucher_type: 'PT', voucher_date: '2026-11-10', cash_account: '1111-B01', total_amount: 7000000, status: 'POSTED', version: 1, idempotency_key: 'init-5' },
    ];
    this.shiftLogs = [];
    this.employeesSensitive = [
      { employee_id: 'emp-1', company_id: 'comp-a', cccd_no: '079201008912', tax_code: '8345123456', bank_account_no: '0071001234567' },
    ];
    this.approvalRequests = [
      { id: 'req-1', company_id: 'comp-a', station_id: 'CH01', status: 'PENDING', version: 1, created_by: 'u-mgr1', amount: 2500000 },
      { id: 'req-self', company_id: 'comp-a', station_id: 'VP', status: 'PENDING', version: 1, created_by: 'u-acc', amount: 1500000 },
    ];
    this.periodLocks = [{ company_id: 'comp-a', lock_date: '2026-10-31', is_active: true }];
    this.auditLogs = [{ id: 'aud-1', company_id: 'comp-a', action_type: 'BOOT', created_at: '2026-11-01T00:00:00Z' }];
  }

  _getActor(actorId) {
    const actor = this.userProfiles.find((u) => u.id === actorId && u.is_active);
    if (!actor) throw new Error('UNAUTHORIZED');
    return actor;
  }

  updateUserProfile(actorId, targetId, patch) {
    const actor = this._getActor(actorId);
    if (actor.role !== 'DIRECTOR') {
      if ('role' in patch || 'company_id' in patch || 'station_id' in patch || 'allowed_station_ids' in patch || 'is_active' in patch) {
        throw new Error('SECURITY_VIOLATION: Khong duoc phep tu nang quyen (role) hoac thay doi pham vi tram!');
      }
    }
    const target = this.userProfiles.find((u) => u.id === targetId);
    if (!target || target.company_id !== actor.company_id) {
      throw new Error('RLS_DENIED');
    }
    Object.assign(target, patch);
    return target;
  }

  selectVouchers(actorId, filter = {}) {
    const actor = this._getActor(actorId);
    return this.vouchers.filter((v) => {
      if (v.company_id !== actor.company_id) return false;
      if (filter.company_id && v.company_id !== filter.company_id) return false;
      if (filter.station_id && v.station_id !== filter.station_id) return false;
      if (filter.cash_account && v.cash_account !== filter.cash_account) return false;
      if (actor.role === 'DIRECTOR' || actor.role === 'ACCOUNTANT') return true;
      if (actor.role === 'STATION_MGR') return actor.allowed_station_ids.includes(v.station_id);
      if (actor.role === 'SALES') return ['PT', 'BC', 'PXK', 'BBDCCN'].includes(v.voucher_type);
      return false;
    });
  }

  selectEmployeesSensitive(actorId) {
    const actor = this._getActor(actorId);
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(actor.role)) {
      return [];
    }
    return this.employeesSensitive.filter((e) => e.company_id === actor.company_id);
  }

  postVoucherRpc(actorId, payload) {
    const actor = this._getActor(actorId);
    if (payload.idempotency_key) {
      const existing = this.vouchers.find((v) => v.idempotency_key === payload.idempotency_key);
      if (existing) {
        return { success: true, idempotent_replay: true, voucher_id: existing.id };
      }
    }
    const lock = this.periodLocks.find((l) => l.company_id === actor.company_id && l.is_active);
    if (lock && payload.voucher_date <= lock.lock_date) {
      throw new Error(`PERIOD_LOCKED: Ngay chung tu ${payload.voucher_date} <= ngay khoa so (${lock.lock_date})`);
    }
    const lines = payload.lines || [];
    const totalDr = lines.reduce((s, l) => s + Number(l.debit_amount ?? l.amount ?? 0), 0);
    const totalCr = lines.reduce((s, l) => s + Number(l.credit_amount ?? l.amount ?? 0), 0);
    if (lines.length === 0 || totalDr <= 0 || Math.abs(totalDr - totalCr) > 0.01) {
      throw new Error(`LEDGER_IMBALANCE: Tong No (${totalDr}) != Tong Co (${totalCr})`);
    }
    const created = {
      id: `v-${this.vouchers.length + 1}`,
      company_id: actor.company_id,
      station_id: payload.station_id,
      voucher_no: payload.voucher_no || `PC-${this.vouchers.length + 1}`,
      voucher_type: payload.voucher_type || 'PC',
      voucher_date: payload.voucher_date,
      total_amount: totalDr,
      status: 'POSTED',
      version: 1,
      idempotency_key: payload.idempotency_key || null,
    };
    this.vouchers.push(created);
    return { success: true, idempotent_replay: false, voucher_id: created.id };
  }

  mutatePostedVoucher(id, op = 'UPDATE') {
    const v = this.vouchers.find((row) => row.id === id);
    if (!v) return;
    if (v.status === 'POSTED') {
      throw new Error(`LEDGER_IMMUTABLE: Cam ${op} truc tiep chung tu da POSTED!`);
    }
  }

  submitShiftM16Rpc(actorId, payload) {
    const actor = this._getActor(actorId);
    if (!['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'].includes(actor.role)) {
      throw new Error('RBAC_DENIED');
    }
    if (payload.idempotency_key) {
      const existing = this.shiftLogs.find((s) => s.idempotency_key === payload.idempotency_key);
      if (existing) {
        return { success: true, idempotent_replay: true, shift_id: existing.id };
      }
    }
    const row = {
      id: `shift-${this.shiftLogs.length + 1}`,
      company_id: actor.company_id,
      station_id: payload.station_id,
      shift_date: payload.shift_date,
      idempotency_key: payload.idempotency_key || null,
    };
    this.shiftLogs.push(row);
    return { success: true, idempotent_replay: false, shift_id: row.id };
  }

  approveRequestRpc(actorId, requestId, expectedVersion, decision) {
    const actor = this._getActor(actorId);
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(actor.role)) {
      throw new Error('RBAC_DENIED');
    }
    const req = this.approvalRequests.find((r) => r.id === requestId && r.company_id === actor.company_id);
    if (!req) throw new Error('NOT_FOUND');
    if (req.version !== expectedVersion) {
      throw new Error(`OPTIMISTIC_LOCK_CONFLICT: version ${req.version} != ${expectedVersion}`);
    }
    if (req.created_by === actor.id) {
      const comp = this.companies.find((c) => c.id === actor.company_id);
      if (!(actor.role === 'DIRECTOR' && comp?.allow_single_owner_self_approval)) {
        throw new Error('MAKER_CHECKER_VIOLATION');
      }
    }
    req.status = decision;
    req.version += 1;
    return { success: true, version: req.version, status: req.status };
  }

  mutateAuditLog(op = 'DELETE') {
    throw new Error(`AUDIT_IMMUTABLE: Cam ${op} tren bang audit_logs!`);
  }
}

const SCENARIO_DEFS = [
  // =========================================================================
  // 24 KỊCH BẢN BẮT BUỘC CHO CI (T01 -> T24)
  // =========================================================================
  {
    id: 'T01',
    group: 'CI_MANDATORY',
    name: '[1.1] ACCOUNTANT tạo tài khoản DIRECTOR -> bị từ chối (RBAC_DENIED)',
    async runLocal() {
      const { validateStaffPayload } = await importApp('src/utils/securityGuards.js');
      const res = validateStaffPayload(
        { full_name: 'Giám đốc Lậu', email: 'fake.dir@hsp.vn', role_code: 'DIRECTOR' },
        { id: 'u-acc', role_code: 'ACCOUNTANT' },
        [{ id: 1, station_name: 'CH01' }]
      );
      assert.equal(res.ok, false);
      assert.match(res.error, /RBAC_DENIED/);
    },
  },
  {
    id: 'T02',
    group: 'CI_MANDATORY',
    name: '[1.2] Tạo nhân sự STATION_MGR không chọn trạm -> bị từ chối',
    async runLocal() {
      const { validateStaffPayload } = await importApp('src/utils/securityGuards.js');
      const res = validateStaffPayload(
        { full_name: 'Cửa hàng trưởng Mới', email: 'cht.new@hsp.vn', role_code: 'STATION_MGR', station_id: '' },
        { id: 'u-dir', role_code: 'DIRECTOR' },
        [{ id: 1, station_name: 'CH01' }]
      );
      assert.equal(res.ok, false);
      assert.match(res.error, /Bắt buộc chọn Trạm/);
    },
  },
  {
    id: 'T03',
    group: 'CI_MANDATORY',
    name: '[1.4] wipeOperationalTransactions bị chặn với non-DIRECTOR, lockDate hoặc Prod',
    async runLocal() {
      const { canWipeOperationalData } = await importApp('src/utils/securityGuards.js');
      const nonDir = canWipeOperationalData({ actor: { role_code: 'ACCOUNTANT' }, isProd: false, dataMode: 'local', accountingLockDate: '' });
      assert.equal(nonDir.allowed, false);
      assert.match(nonDir.error, /RBAC_DENIED/);

      const locked = canWipeOperationalData({ actor: { role_code: 'DIRECTOR' }, isProd: false, dataMode: 'local', accountingLockDate: '2026-10-31' });
      assert.equal(locked.allowed, false);
      assert.match(locked.error, /PERIOD_LOCKED/);

      const prod = canWipeOperationalData({ actor: { role_code: 'DIRECTOR' }, isProd: true, dataMode: 'supabase', accountingLockDate: '' });
      assert.equal(prod.allowed, false);
      assert.match(prod.error, /WIPE_BLOCKED_PROD/);
    },
  },
  {
    id: 'T04',
    group: 'CI_MANDATORY',
    name: '[1.5] Requests: Chặn DIRECTOR duyệt thẳng từ PENDING & chặn tự duyệt phiếu của mình',
    async runLocal() {
      const { evaluateRequestAction } = await importApp('src/utils/securityGuards.js');
      const bypassTier = evaluateRequestAction({
        req: { id: 'r1', status: 'PENDING', created_by: 'u-mgr1' },
        actor: { id: 'u-dir', role_code: 'DIRECTOR' },
        actionStatus: 'APPROVED',
      });
      assert.equal(bypassTier.allowed, false);
      assert.match(bypassTier.error, /TWO_TIER_FLOW_DENIED/);

      const selfApprove = evaluateRequestAction({
        req: { id: 'r2', status: 'CHECKED', created_by: 'u-dir' },
        actor: { id: 'u-dir', role_code: 'DIRECTOR' },
        actionStatus: 'APPROVED',
      });
      assert.equal(selfApprove.allowed, false);
      assert.match(selfApprove.error, /MAKER_CHECKER_DENIED/);

      const checkTier1 = evaluateRequestAction({
        req: { id: 'r1', status: 'PENDING', created_by: 'u-mgr1' },
        actor: { id: 'u-acc', role_code: 'ACCOUNTANT' },
        actionStatus: 'CHECKED',
      });
      assert.equal(checkTier1.allowed, true);
    },
  },
  {
    id: 'T05',
    group: 'CI_MANDATORY',
    name: '[1.6, 7.8] dataMode.js: Production thiếu Supabase config hoặc MODE!=supabase -> throw lỗi',
    async runLocal() {
      const prevProd = process.env.PROD;
      const prevMode = process.env.VITE_DATA_MODE;
      const prevUrl = process.env.VITE_SUPABASE_URL;
      const prevAnon = process.env.VITE_SUPABASE_ANON_KEY;
      try {
        process.env.PROD = 'true';
        process.env.VITE_DATA_MODE = 'local';
        delete process.env.VITE_SUPABASE_URL;
        delete process.env.VITE_SUPABASE_ANON_KEY;
        const dm1 = await import(`${pathToFileURL(path.join(WORKSPACE, 'src/utils/dataMode.js')).href}?t=${Date.now()}_1`);
        assert.throws(() => dm1.getDataMode(), /Security Config Error/);

        process.env.VITE_DATA_MODE = 'supabase';
        const dm2 = await import(`${pathToFileURL(path.join(WORKSPACE, 'src/utils/dataMode.js')).href}?t=${Date.now()}_2`);
        assert.throws(() => dm2.getDataMode(), /Security Config Error/);
      } finally {
        if (prevProd === undefined) delete process.env.PROD; else process.env.PROD = prevProd;
        if (prevMode === undefined) delete process.env.VITE_DATA_MODE; else process.env.VITE_DATA_MODE = prevMode;
        if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL; else process.env.VITE_SUPABASE_URL = prevUrl;
        if (prevAnon === undefined) delete process.env.VITE_SUPABASE_ANON_KEY; else process.env.VITE_SUPABASE_ANON_KEY = prevAnon;
      }
    },
  },
  {
    id: 'T06',
    group: 'CI_MANDATORY',
    name: '[2.1] Chốt 1 (accountingHealthCheck): chứng từ Σ Nợ ≠ Σ Có -> ERROR nêu rõ voucher_no',
    async runLocal() {
      const { runAccountingHealthCheck } = await importApp('src/utils/accountingHealthCheck.js');
      const hc = runAccountingHealthCheck('2026-11', {
        allJournalEntries: [
          {
            id: 'e-bad',
            entry_date: '2026-11-12',
            voucher_no: 'PKT-IMBAL-99',
            debit_account: '642',
            credit_account: '1111-VP',
            debit_amount: 5000000,
            credit_amount: 4500000,
            doc_status: 'POSTED',
          },
        ],
      });
      const chk1 = hc.results.find((r) => r.id === 1);
      assert.equal(chk1.status, 'ERROR');
      assert.ok(chk1.imbalancedVouchers.includes('PKT-IMBAL-99'));
    },
  },
  {
    id: 'T07',
    group: 'CI_MANDATORY',
    name: '[2.2] Chốt 3: tồn kho / bồn âm -> ERROR; thiếu S10-DN -> UNVERIFIED',
    async runLocal() {
      const { runAccountingHealthCheck } = await importApp('src/utils/accountingHealthCheck.js');
      const ob1561 = { accounts: [{ account_code: '1561', opening_debit: 500000000, opening_credit: 0 }] };

      const hcNeg = runAccountingHealthCheck('2026-11', {
        openingBalances: ob1561,
        s10InventorySummary: 500000000,
        tanks: [{ tank_code: 'BON-DO05-CH01', station_code: 'HSP-CH01', current_volume: -1290.73 }],
      });
      assert.equal(hcNeg.results.find((r) => r.id === 3).status, 'ERROR');

      const hcNoS10 = runAccountingHealthCheck('2026-11', { openingBalances: ob1561 });
      const chk3Missing = hcNoS10.results.find((r) => r.id === 3);
      assert.equal(chk3Missing.status, 'UNVERIFIED');
      assert.equal(chk3Missing.statusLabel, 'CHƯA KIỂM');
    },
  },
  {
    id: 'T08',
    group: 'CI_MANDATORY',
    name: '[2.4] Chốt 6 (tạm ứng) & Chốt 7 (số chứng từ) khi rỗng -> UNVERIFIED (KHÔNG PASS)',
    async runLocal() {
      const { runAccountingHealthCheck } = await importApp('src/utils/accountingHealthCheck.js');
      const hcEmpty = runAccountingHealthCheck('2026-11', {
        allJournalEntries: [],
        advanceSettlements: [],
        voucherVault: [],
      });
      const chk6 = hcEmpty.results.find((r) => r.id === 6);
      const chk7 = hcEmpty.results.find((r) => r.id === 7);
      assert.equal(chk6.status, 'UNVERIFIED');
      assert.equal(chk6.statusLabel, 'CHƯA KIỂM');
      assert.notEqual(chk6.status, 'PASS');
      assert.equal(chk7.status, 'UNVERIFIED');
      assert.equal(chk7.statusLabel, 'CHƯA KIỂM');
      assert.notEqual(chk7.status, 'PASS');
    },
  },
  {
    id: 'T09',
    group: 'CI_MANDATORY',
    name: '[2.6] periodBalanceEngine: thêm bút toán DRAFT / PENDING -> số dư kỳ không đổi',
    async runLocal() {
      const { computeAccountBalance } = await importApp('src/utils/periodBalanceEngine.js');
      const ob = { accounts: [{ account_code: '1111', opening_debit: 10000000, opening_credit: 0 }] };
      const baseEntries = [
        { id: '1', entry_date: '2026-11-10', debit_account: '1111', credit_account: '131', amount: 5000000, doc_status: 'POSTED' },
      ];
      const extraDraftPending = [
        ...baseEntries,
        { id: '2', entry_date: '2026-11-11', debit_account: '1111', credit_account: '131', amount: 90000000, doc_status: 'DRAFT' },
        { id: '3', entry_date: '2026-11-12', debit_account: '1111', credit_account: '131', amount: 80000000, doc_status: 'PENDING' },
      ];
      const b1 = computeAccountBalance('1111', '2026-11-01', '2026-11-30', ob, baseEntries);
      const b2 = computeAccountBalance('1111', '2026-11-01', '2026-11-30', ob, extraDraftPending);
      assert.equal(b1.closeDebit, 15000000);
      assert.equal(b2.closeDebit, b1.closeDebit);
      assert.equal(b2.closeCredit, b1.closeCredit);
    },
  },
  {
    id: 'T10',
    group: 'CI_MANDATORY',
    name: '[2.7] periodBalanceEngine: công nợ 131 & 331 theo đối tác (đủ đầu kỳ KH + NCC) khớp sổ cái',
    async runLocal() {
      const { computeAccountBalance, computePartnerBalances } = await importApp('src/utils/periodBalanceEngine.js');
      const ob = {
        accounts: [
          { account_code: '131', opening_debit: 40000000, opening_credit: 0 },
          { account_code: '331', opening_debit: 100000000, opening_credit: 20000000 },
        ],
        partners: [
          { partner_type: 'CUSTOMER', partner_id: 'KH-TP', partner_name: 'Thành Phát', opening_debit: 40000000, opening_credit: 0 },
          { partner_type: 'SUPPLIER', partner_id: 'NCC-PLX', partner_name: 'Petrolimex', opening_debit: 100000000, opening_credit: 0 },
          { partner_type: 'SUPPLIER', partner_id: 'NCC-HG', partner_name: 'Hoàng Gia', opening_debit: 0, opening_credit: 20000000 },
        ],
      };
      const entries = [
        { id: 'e1', entry_date: '2026-11-12', debit_account: '131', credit_account: '5111', partner_id: 'KH-TP', amount: 160000000, doc_status: 'POSTED' },
        { id: 'e2', entry_date: '2026-11-18', debit_account: '1121', credit_account: '131', partner_id: 'KH-TP', amount: 150000000, doc_status: 'POSTED' },
        { id: 'e3', entry_date: '2026-11-03', debit_account: '1561', credit_account: '331', partner_id: 'NCC-PLX', amount: 522500000, doc_status: 'POSTED' },
        { id: 'e4', entry_date: '2026-11-18', debit_account: '331', credit_account: '1121', partner_id: 'NCC-PLX', amount: 400000000, doc_status: 'POSTED' },
      ];
      const gl131 = computeAccountBalance('131', '2026-11-01', '2026-11-30', ob, entries);
      const gl331 = computeAccountBalance('331', '2026-11-01', '2026-11-30', ob, entries);
      const pMap = computePartnerBalances('2026-11-01', '2026-11-30', ob, entries, []);
      const sumArClose = Object.values(pMap)
        .filter((p) => p && p.partner_id)
        .reduce((s, p) => s + Number(p.ar_close_debit || 0) - Number(p.ar_close_credit || 0), 0);
      const sumApClose = Object.values(pMap)
        .filter((p) => p && p.partner_id)
        .reduce((s, p) => s + Number(p.ap_close_credit || 0) - Number(p.ap_close_debit || 0), 0);
      assert.equal(sumArClose, gl131.closeDebit - gl131.closeCredit);
      assert.equal(sumApClose, gl331.closeCredit - gl331.closeDebit);
    },
  },
  {
    id: 'T11',
    group: 'CI_MANDATORY',
    name: '[2.9] fuelMatcher: "Phí vận chuyển 1920 km" -> UNKNOWN (is_fuel: false)',
    async runLocal() {
      const { matchFuelItem } = await importApp('src/utils/fuelMatcher.js');
      const res = matchFuelItem('Phí vận chuyển 1920 km');
      assert.equal(res.fuel_type, 'UNKNOWN');
      assert.equal(res.is_fuel, false);
    },
  },
  {
    id: 'T12',
    group: 'CI_MANDATORY',
    name: '[2.10] xmlInvoiceParser: tổng dòng hàng + BVMT - CK lệch TgTTTBSo -> valid: false',
    async runLocal() {
      const { parseSupplierFuelXmlInvoice } = await importApp('src/utils/xmlInvoiceParser.js');
      const xmlBad = `<HDon><DLHDon>
        <TTChung><KHHDon>1C26TPL</KHHDon><SHDon>000999</SHDon><NLap>2026-11-10</NLap><TCHDon>1</TCHDon></TTChung>
        <NDHDon>
          <NBan><Ten>Petrolimex</Ten><MST>0302222222</MST></NBan>
          <NMua><Ten>Test Buyer</Ten><MST>0300000001</MST></NMua>
          <DSHHDVu>
            <HHDVu><STT>1</STT><TChat>1</TChat><THHDVu>Xăng RON 95-III</THHDVu><SoLuong>1000</SoLuong><DonGia>18000</DonGia><ThTien>18000000</ThTien><TThue>1800000</TThue></HHDVu>
            <HHDVu><STT>2</STT><TChat>1</TChat><THHDVu>Thuế BVMT</THHDVu><SoLuong>1000</SoLuong><DonGia>2000</DonGia><ThTien>2000000</ThTien><TThue>200000</TThue></HHDVu>
            <HHDVu><STT>3</STT><TChat>3</TChat><THHDVu>CKTM</THHDVu><SoLuong>1000</SoLuong><DonGia>-500</DonGia><ThTien>-500000</ThTien><TThue>-50000</TThue></HHDVu>
          </DSHHDVu>
          <TToan><TgTCThue>19500000</TgTCThue><TgTThue>1950000</TgTThue><TgTTTBSo>21500000</TgTTTBSo></TToan>
        </NDHDon>
      </DLHDon></HDon>`;
      const parsed = parseSupplierFuelXmlInvoice(xmlBad, 'mismatch.xml');
      assert.equal(parsed.valid, false);
      assert.equal(parsed.success, false);
    },
  },
  {
    id: 'T13',
    group: 'CI_MANDATORY',
    name: '[2.13] cogsEngine: idempotent khi chạy lại 2 lần & điều chỉnh sinh GV-BQGQ-ADJ-YYYYMM-n',
    async runLocal() {
      const { computeMonthlyCOGSUnified, buildMonthlyCOGSJournalPlan, nextCogsAdjustmentVoucherNo } = await importApp('src/utils/cogsEngine.js');
      const cfg = {
        fuelLossNormVersions: [{ id: 'v26', effective_from: '2026-01-01', effective_to: '2026-12-31', norms: [{ fuel_code: 'RON95_III', tt43_total_pct: 0.25, internal_total_pct: 0.15 }] }],
      };
      const preview = computeMonthlyCOGSUnified({
        monthKey: '2026-11',
        openingBalances: { inventory: [{ item_code: 'RON95_III', opening_qty: 10000, opening_value: 190000000 }] },
        shiftLogs: [{ shift_date: '2026-11-15', nozzle_readings: [{ item_code: 'RON95_III', sold_liters: 2000 }] }],
        systemConfig: cfg,
      });
      assert.equal(preview.success, true);

      const p1 = buildMonthlyCOGSJournalPlan({ monthKey: '2026-11', preview, existingEntries: [], user: { name: 'KTT' } });
      const p2 = buildMonthlyCOGSJournalPlan({ monthKey: '2026-11', preview, existingEntries: p1.entriesToAppend, user: { name: 'KTT' } });
      assert.equal(p2.alreadyPosted, true);
      assert.equal(p2.idempotent, true);
      assert.equal(p2.entriesToAppend.length, 0);

      const pAdj = buildMonthlyCOGSJournalPlan({
        monthKey: '2026-11',
        preview: { ...preview, totalCommercialAmount: preview.totalCommercialAmount + 250000 },
        existingEntries: p1.entriesToAppend,
        user: { name: 'KTT' },
      });
      assert.equal(pAdj.entriesToAppend[0].voucher_no, 'GV-BQGQ-ADJ-202611-1');
      assert.equal(nextCogsAdjustmentVoucherNo('2026-11', [...p1.entriesToAppend, ...pAdj.entriesToAppend]), 'GV-BQGQ-ADJ-202611-2');
    },
  },
  {
    id: 'T14',
    group: 'CI_MANDATORY',
    name: '[2.14] cogsEngine: allowed_loss_percent = 0 giữ nguyên 0% (không đổi thành 0.12%)',
    async runLocal() {
      const { computeTankLossMetricsNormalized, computeMonthlyCOGSUnified } = await importApp('src/utils/cogsEngine.js');
      const cfg = {
        fuelLossNormVersions: [{ id: 'v26', effective_from: '2026-01-01', effective_to: '2026-12-31', norms: [{ fuel_code: 'DO_0001S', tt43_total_pct: 0.14, internal_total_pct: 0.12 }] }],
        tanks: [{ id: 't1', tank_code: 'B4', item_code: 'DO-0001S' }],
      };
      const metrics = computeTankLossMetricsNormalized(
        { tank_id: 't1', fuel_type: 'DO_0001S', log_date: '2026-11-15', opening_liters: 10000, egas_sold_liters: 2000, actual_closing_liters: 7999, allowed_loss_percent: 0 },
        cfg
      );
      assert.equal(metrics.allowed_loss_percent, 0);
      assert.equal(metrics.is_exceeded, true);

      const cogs = computeMonthlyCOGSUnified({
        monthKey: '2026-11',
        openingBalances: { inventory: [{ item_code: 'DO-0001S', opening_qty: 10000, opening_value: 165000000 }] },
        tankLogs: [{ tank_id: 't1', fuel_type: 'DO_0001S', log_date: '2026-11-15', opening_liters: 10000, imported_liters: 0, egas_sold_liters: 2000, actual_closing_liters: 7995, allowed_loss_percent: 0 }],
        systemConfig: cfg,
      });
      const det = cogs.fuelDetails.find((d) => d.item_code === 'DO_0001S');
      assert.equal(det.allowed_loss_percent_applied, 0);
      assert.equal(det.excess_loss_qty, 5);
    },
  },
  {
    id: 'T15',
    group: 'CI_MANDATORY',
    name: '[2.15] resolveLossNormVersion("2027-01-15") khi thiếu định mức 2027 -> throw MISSING_LOSS_NORM_FOR_PERIOD',
    async runLocal() {
      const { resolveLossNormVersion } = await importApp('src/utils/tt99ComplianceEngine.js');
      const cfg2026 = {
        fuelLossNormVersions: [{ id: 'v26', effective_from: '2026-01-01', effective_to: '2026-12-31', norms: [{ fuel_code: 'RON95_III', tt43_total_pct: 0.25, internal_total_pct: 0.15 }] }],
      };
      assert.throws(() => resolveLossNormVersion(cfg2026, '2027-01-15'), /MISSING_LOSS_NORM_FOR_PERIOD/);
    },
  },
  {
    id: 'T16',
    group: 'CI_MANDATORY',
    name: '[2.18] nextMonotonicVoucherNo: xóa chứng từ lớn nhất -> số tiếp theo vẫn tăng tiến, không trùng số cũ',
    async runLocal() {
      const { nextMonotonicVoucherNo } = await importApp('src/utils/ledgerGuards.js');
      const r1 = nextMonotonicVoucherNo({
        voucherType: 'NVK',
        voucherDate: '2026-11-20',
        voucherVault: [{ voucher_no: 'NVK-2611-0004' }],
        highWaterMarks: {},
      });
      assert.equal(r1.voucherNo, 'NVK-2611-0005');
      // Giả lập NVK-2611-0005 đã bị xóa khỏi voucherVault, chỉ giữ highWaterMarks
      const r2 = nextMonotonicVoucherNo({
        voucherType: 'NVK',
        voucherDate: '2026-11-20',
        voucherVault: [{ voucher_no: 'NVK-2611-0004' }],
        highWaterMarks: r1.nextHighWaterMarks,
      });
      assert.equal(r2.voucherNo, 'NVK-2611-0006');
    },
  },
  {
    id: 'T17',
    group: 'CI_MANDATORY',
    name: '[2.20] validateReversalOrAdjustment: đảo cùng 1 bút toán lần 2 -> từ chối (ALREADY_REVERSED)',
    async runLocal() {
      const { validateReversalOrAdjustment } = await importApp('src/utils/ledgerGuards.js');
      const res = validateReversalOrAdjustment({
        originalEntry: { id: 'j1', voucher_no: 'PC-2611-0001', entry_date: '2026-11-10', is_reversed: true, reversed_by: 'PKT-ADJ-001' },
        adjustmentDate: '2026-11-20',
        lockDate: '',
        user: { role_code: 'ACCOUNTANT' },
      });
      assert.equal(res.success, false);
      assert.equal(res.errorCode, 'ALREADY_REVERSED');
    },
  },
  {
    id: 'T18',
    group: 'CI_MANDATORY',
    name: '[6.1] CurrencyInput.parseCurrencyString: "1.500" ở allowDecimal: true -> NaN; "1,5" -> 1.5; "1500,5" -> 1500.5',
    async runLocal() {
      const { parseCurrencyString } = await importJsxViaEsbuild('src/components/CurrencyInput.jsx');
      assert.equal(Number.isNaN(parseCurrencyString('1.500', { allowDecimal: true })), true, '"1.500" phải trả NaN để ngăn lỗi x1000');
      assert.equal(Number.isNaN(parseCurrencyString('1.5', { allowDecimal: true })), true);
      assert.equal(Number.isNaN(parseCurrencyString('10.000,5', { allowDecimal: true })), true);
      assert.equal(parseCurrencyString('1,5', { allowDecimal: true }), 1.5);
      assert.equal(parseCurrencyString('1500', { allowDecimal: true }), 1500);
      assert.equal(parseCurrencyString('1500,5', { allowDecimal: true }), 1500.5);
      // Số nguyên từ chối dấu thập phân
      assert.equal(Number.isNaN(parseCurrencyString('1,5', { allowDecimal: false })), true);
      assert.equal(Number.isNaN(parseCurrencyString('100,5', { allowDecimal: false })), true);
    },
  },
  {
    id: 'T19',
    group: 'CI_MANDATORY',
    name: '[4.7] STATION_MGR không có trạm được gán -> getAllowedStations & filterByStationScope trả []',
    async runLocal() {
      const { getAllowedStations, filterByStationScope } = await importApp('src/utils/appSafetyGuards.js');
      const stations = [{ id: 1, station_code: 'HSP-CH01' }, { id: 2, station_code: 'HSP-CH02' }];
      const rows = [{ id: 's1', station_id: 1, station_code: 'HSP-CH01' }];
      const unassigned = { id: 'm0', role_code: 'STATION_MGR' };
      const fakeAll = { id: 'm1', role_code: 'STATION_MGR', station_id: 'ALL', allowed_station_ids: ['ALL'] };
      assert.deepEqual(getAllowedStations(unassigned, stations), []);
      assert.deepEqual(getAllowedStations(fakeAll, stations), []);
      assert.deepEqual(filterByStationScope(rows, unassigned, 'ALL'), []);
      assert.deepEqual(filterByStationScope(rows, fakeAll, '1'), []);
    },
  },
  {
    id: 'T20',
    group: 'CI_MANDATORY',
    name: '[4.1, 1B] TreasuryAndLoans: thiếu dữ liệu -> trả null / "Chưa có dữ liệu", không số giả 80.43M/13.24B/1.25B',
    async runLocal() {
      const { computeCashflowStartingCash, computeForecastOutflowFromLedger } = await importApp('src/utils/appSafetyGuards.js');
      const cash = computeCashflowStartingCash(null);
      assert.equal(cash.hasData, false);
      assert.equal(cash.startingCash, null);
      assert.equal(cash.label111, 'Chưa có dữ liệu');
      assert.equal(cash.label112, 'Chưa có dữ liệu');

      const outflow = computeForecastOutflowFromLedger({});
      assert.equal(outflow.supplierPayables14Days, null);
      assert.equal(outflow.fixedOpEx14Days, null);
      assert.equal(outflow.totalOutflow14Days, 0);
    },
  },
  {
    id: 'T21',
    group: 'CI_MANDATORY',
    name: '[6.9, 1C] validatePrintDocumentReadiness & buildTt99DecisionCode: thiếu TK Nợ/Có hoặc pháp nhân -> chặn in',
    async runLocal() {
      const { validatePrintDocumentReadiness, buildTt99DecisionCode } = await importApp('src/utils/appSafetyGuards.js');
      assert.equal(validatePrintDocumentReadiness({ companyLegal: { companyName: '', taxCode: '' }, debitAccount: '1111', creditAccount: '131' }).allowed, false);
      assert.equal(validatePrintDocumentReadiness({ companyLegal: { companyName: 'ABC', taxCode: '0300000001' }, debitAccount: '', creditAccount: '131', requireAccounts: true }).allowed, false);
      assert.equal(buildTt99DecisionCode({ companyName: '', taxCode: '' }, 2026).valid, false);
      const dyn = buildTt99DecisionCode({ companyName: 'Công ty TNHH Minh Phát Petro', shortCode: 'MPP', taxCode: '0300000002' }, 2026);
      assert.equal(dyn.valid, true);
      assert.equal(dyn.decisionNo, '01/2026/QĐ-MPP');
    },
  },
  {
    id: 'T22',
    group: 'CI_MANDATORY',
    name: '[6.10, 6.16] clearSensitiveCachesOnLogoutAsync xóa sạch localStorage, sessionStorage & IndexedDB',
    async runLocal() {
      const { ls, ss } = installMockWebStorage();
      const { clearSensitiveCachesOnLogoutAsync } = await importApp('src/utils/safeStorage.js');
      const { enqueueOfflineShift, getPendingShiftCount } = await importApp('src/utils/offlineShiftQueue.js');
      ls.setItem('hsp_erp_v29_vouchers', '[{secret:1}]');
      ls.setItem('hsp_eoffice_session', 'active');
      ls.setItem('sb-demo-auth-token', 'jwt');
      ss.setItem('temp_secret', '123');
      await enqueueOfflineShift({ station_id: 1, shift_date: '2026-11-28', total_amount_vnd: 1000 });
      assert.equal(await getPendingShiftCount(), 1);

      await clearSensitiveCachesOnLogoutAsync();
      assert.equal(await getPendingShiftCount(), 0);
      assert.equal(ls.getItem('hsp_erp_v29_vouchers'), null);
      assert.equal(ls.getItem('hsp_eoffice_session'), null);
      assert.equal(ls.getItem('sb-demo-auth-token'), null);
      assert.equal(ss.length, 0);
    },
    async runStaging(ctx) {
      if (!ctx.testUsers.directorEmail || !ctx.testUsers.directorPass) {
        return { skippedReason: 'Thiếu STAGING_TEST_DIRECTOR_EMAIL/PASSWORD' };
      }
      const client = createStagingAnonClient(ctx);
      const { data, error } = await client.auth.signInWithPassword({ email: ctx.testUsers.directorEmail, password: ctx.testUsers.directorPass });
      assert.equal(error, null);
      assert.ok(data?.session?.access_token);
      await client.auth.signOut();
      return { passed: true };
    },
  },
  {
    id: 'T23',
    group: 'CI_MANDATORY',
    name: '[1.10, 7.7, 5B] Gỡ bỏ hoàn toàn Telegram + Quét src/ & dist/assets/*.js: 0 telegramNotifier, VITE_TELEGRAM_, api.telegram.org, DEMO_PROFILES',
    async runLocal() {
      // 1. telegramNotifier.js không còn tồn tại trên đĩa
      const notifierPath = path.join(WORKSPACE, 'src/lib/telegramNotifier.js');
      assert.equal(fs.existsSync(notifierPath), false, 'src/lib/telegramNotifier.js vẫn còn tồn tại trên đĩa');

      // 2. Quét toàn bộ src/**/*.{js,jsx}: 0 telegramNotifier / sendTelegramAlert / VITE_TELEGRAM_ / api.telegram.org
      const srcFiles = [];
      const walkSrc = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walkSrc(full);
          else if (/\.(js|jsx)$/i.test(entry.name)) srcFiles.push(full);
        }
      };
      walkSrc(path.join(WORKSPACE, 'src'));
      assert.ok(srcFiles.length > 0, 'Không tìm thấy file nguồn trong src/');

      const forbiddenTokens = ['telegramNotifier', 'sendTelegramAlert', 'VITE_TELEGRAM_', 'api.telegram.org'];
      const legacyCleanupAllowlist = new Set([
        path.normalize('src/utils/dataMode.js'),
        path.normalize('src/utils/vaultCrypto.js'),
      ]);

      for (const file of srcFiles) {
        const rel = path.normalize(path.relative(WORKSPACE, file));
        const content = fs.readFileSync(file, 'utf8');
        for (const token of forbiddenTokens) {
          assert.equal(content.includes(token), false, `File ${rel} còn chứa token bị cấm: ${token}`);
        }
        if (/telegram/i.test(content)) {
          assert.ok(
            legacyCleanupAllowlist.has(rel),
            `File ${rel} còn tham chiếu 'telegram' ngoài danh sách legacy cleanup`
          );
          const stripped = content.replace(/hsp_telegram_config/g, '');
          assert.equal(
            /telegram/i.test(stripped),
            false,
            `File ${rel} chỉ được phép giữ key 'hsp_telegram_config' để dọn legacy cache`
          );
        }
      }

      // 3. Quét bundle dist/assets/*.js: 0 VITE_TELEGRAM_, api.telegram.org, telegramNotifier, DEMO_PROFILES
      const assetsDir = path.join(WORKSPACE, 'dist/assets');
      assert.ok(fs.existsSync(assetsDir), 'Phải chạy npm run build trước khi kiểm tra T23 (dist/assets không tồn tại)');
      const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
      assert.ok(jsFiles.length > 0, 'Không tìm thấy bundle .js nào trong dist/assets');
      for (const file of jsFiles) {
        const content = fs.readFileSync(path.join(assetsDir, file), 'utf8');
        assert.equal(content.includes('VITE_TELEGRAM_'), false, `Bundle ${file} còn chứa VITE_TELEGRAM_`);
        assert.equal(content.includes('api.telegram.org'), false, `Bundle ${file} còn chứa api.telegram.org`);
        assert.equal(content.includes('telegramNotifier'), false, `Bundle ${file} còn chứa telegramNotifier`);
        assert.equal(content.includes('DEMO_PROFILES'), false, `Bundle ${file} còn chứa DEMO_PROFILES`);
      }
    },
  },
  {
    id: 'T24',
    group: 'CI_MANDATORY',
    name: '[3.1] vaultCrypto: 0 Math.random(), CSPRNG >= 12 ký tự, PBKDF2 600000 vòng & AAD',
    async runLocal() {
      const vaultSrc = fs.readFileSync(path.join(WORKSPACE, 'src/utils/vaultCrypto.js'), 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(vaultSrc), false, 'vaultCrypto.js không được phép chứa Math.random()');
      const {
        VAULT_KDF_ITERATIONS_V2,
        generateRandomPassword,
        evaluatePassphraseStrength,
        generateSalt,
        deriveKeyFromPassphrase,
        encryptJson,
        decryptJson,
      } = await importApp('src/utils/vaultCrypto.js');

      assert.equal(VAULT_KDF_ITERATIONS_V2, 600000);
      const pwd = generateRandomPassword(12);
      assert.ok(pwd.length >= 12);
      assert.equal(evaluatePassphraseStrength(pwd).isAcceptable, true);

      const salt = generateSalt();
      const key = await deriveKeyFromPassphrase('Strong@Vault#2026', salt, { iterations: VAULT_KDF_ITERATIONS_V2 });
      const enc = await encryptJson({ ok: 1 }, key, { salt, iterations: VAULT_KDF_ITERATIONS_V2, aad: { company_id: 'C1', record_type: 'VAULT' } });
      assert.equal(enc.iterations, 600000);
      const dec = await decryptJson(enc, key, { aad: { company_id: 'C1', record_type: 'VAULT' } });
      assert.equal(dec.ok, 1);
      await assert.rejects(() => decryptJson(enc, key, { aad: { company_id: 'C2', record_type: 'VAULT' } }));
    },
  },

  // =========================================================================
  // KIỂM SOÁT BỔ SUNG ĐÃ GIỮ NGUYÊN TỪ SUITE CŨ (E01 -> E04)
  // =========================================================================
  {
    id: 'E01',
    group: 'SUPPLEMENTAL',
    name: 'RLS Contract: Chéo company_id, chéo trạm, tự nâng role & PII employees_sensitive',
    async runLocal() {
      const db = new PostgresSecurityContractSimulator();
      const sqlContent = fs.readFileSync(path.join(WORKSPACE, 'supabase/migrations/003_rls_audit_storage.sql'), 'utf8');
      assert.ok(sqlContent.includes('protect_user_profile_privilege_escalation'));
      assert.throws(() => db.updateUserProfile('u-acc', 'u-acc', { role: 'DIRECTOR' }), /SECURITY_VIOLATION/);
      assert.equal(db.selectVouchers('u-dir', { company_id: 'comp-b' }).length, 0);
      assert.equal(db.selectVouchers('u-mgr1', { station_id: 'CH02' }).length, 0);
      assert.equal(db.selectEmployeesSensitive('u-mgr1').length, 0);
      assert.equal(db.selectEmployeesSensitive('u-sales').length, 0);
      assert.equal(db.selectEmployeesSensitive('u-acc').length, 1);
    },
    async runStaging(ctx) {
      if (!ctx.testUsers.stationMgrEmail || !ctx.testUsers.stationMgrPass) {
        return { skippedReason: 'Thiếu STAGING_TEST_STATION_MGR_EMAIL/PASSWORD' };
      }
      const client = createStagingAnonClient(ctx);
      const { data: authRes } = await client.auth.signInWithPassword({ email: ctx.testUsers.stationMgrEmail, password: ctx.testUsers.stationMgrPass });
      const { error: updErr } = await client.from('user_profiles').update({ role: 'DIRECTOR' }).eq('id', authRes.user.id);
      assert.ok(updErr);
      const { data: piiRows } = await client.from('employees_sensitive').select('*');
      assert.equal((piiRows || []).length, 0);
      await client.auth.signOut();
      return { passed: true };
    },
  },
  {
    id: 'E02',
    group: 'SUPPLEMENTAL',
    name: 'Idempotency (chốt ca M16/phiếu chi) & Optimistic Locking (xung đột version) & Audit bất biến',
    async runLocal() {
      const db = new PostgresSecurityContractSimulator();
      const s1 = db.submitShiftM16Rpc('u-mgr1', { station_id: 'CH01', shift_date: '2026-11-27', idempotency_key: 'idem-1' });
      const s2 = db.submitShiftM16Rpc('u-mgr1', { station_id: 'CH01', shift_date: '2026-11-27', idempotency_key: 'idem-1' });
      assert.equal(s1.shift_id, s2.shift_id);
      assert.equal(s2.idempotent_replay, true);

      const first = db.approveRequestRpc('u-acc', 'req-1', 1, 'APPROVED');
      assert.equal(first.version, 2);
      assert.throws(() => db.approveRequestRpc('u-dir', 'req-1', 1, 'REJECTED'), /OPTIMISTIC_LOCK_CONFLICT/);
      assert.throws(() => db.mutateAuditLog('DELETE'), /AUDIT_IMMUTABLE/);
    },
    async runStaging(ctx) {
      const admin = createStagingAdminClient(ctx);
      if (!admin) return { skippedReason: 'Dùng sql_integrity_tests.sql (ROLLBACK an toàn) trên Staging DB' };
      const { error } = await admin.from('audit_logs').delete().neq('id', '00000000-0000-0000-0000-000000000000');
      assert.ok(error);
      return { passed: true };
    },
  },
  {
    id: 'E03',
    group: 'SUPPLEMENTAL',
    name: 'Audit Log bắt buộc Xuất Excel & Xem PII + Offline Shift Queue giữ idempotency_key',
    async runLocal() {
      const { ls } = installMockWebStorage();
      const { exportExcelWithAudit } = await importApp('src/services/exportService.js');
      const { revealSensitiveFieldWithAudit } = await importApp('src/services/hrService.js');
      const { createMemoryShiftStoreAdapter, enqueueOfflineShift, syncPendingShifts } = await importApp('src/utils/offlineShiftQueue.js');

      ls.setFailWrite(true);
      const blkExp = await exportExcelWithAudit({
        reportType: 'B01_DN',
        reportName: 'B01',
        actor: { full_name: 'GĐ', role_code: 'DIRECTOR' },
        rows: [{ x: 1 }],
        skipDownload: true,
      });
      assert.equal(blkExp.ok, false);
      assert.equal(blkExp.blocked, true);

      const blkPii = await revealSensitiveFieldWithAudit({
        actor: { id: 'u-dir', full_name: 'GĐ', role_code: 'DIRECTOR' },
        employeeId: 'e1',
        fieldName: 'CCCD',
      });
      assert.equal(blkPii.allowed, false);
      assert.equal(blkPii.auditOk, false);

      ls.setFailWrite(false);
      const adapter = createMemoryShiftStoreAdapter();
      const q = await enqueueOfflineShift({ station_id: 1, shift_date: '2026-11-27', egas_revenue: 32000000 }, { adapter });
      const origKey = q.record.idempotency_key;
      let syncedKey = null;
      const syncOk = await syncPendingShifts(async (p) => { syncedKey = p.idempotency_key; return { data: { ok: true }, error: null }; }, { adapter });
      assert.equal(syncOk.syncedCount, 1);
      assert.equal(syncedKey, origKey);
    },
  },
  {
    id: 'E04',
    group: 'SUPPLEMENTAL',
    name: 'Khóa kỳ GMT+7 (DD/MM/YYYY, fail-closed) + Sổ cái bất biến + Chặn xuất âm kho (validateStockAndTankNonNegative)',
    async runLocal() {
      const { checkPeriodLockedStrict, validateDeleteManualJournal } = await importApp('src/utils/ledgerGuards.js');
      const { validateStockAndTankNonNegative } = await importApp('src/utils/tt99ComplianceEngine.js');

      assert.equal(checkPeriodLockedStrict('15/11/2026', '2026-11-30'), true);
      assert.equal(checkPeriodLockedStrict('invalid-date', '2026-11-30'), true, 'Invalid date phải fail-closed bị khóa');
      assert.equal(validateDeleteManualJournal({ entry: { id: 'j1', doc_status: 'POSTED', entry_date: '2026-11-20' }, user: { role_code: 'DIRECTOR' } }).errorCode, 'IMMUTABLE_LEDGER_USE_REVERSAL');

      const negBlocked = validateStockAndTankNonNegative({
        itemLabel: 'DO 0,05S CH01',
        openingQty: 5000,
        inboundQty: 0,
        outboundQty: 5785,
        roleCode: 'STATION_MGR',
      });
      assert.equal(negBlocked.allowed, false);
      assert.equal(negBlocked.projectedClosing, -785);
    },
  },
  {
    id: 'E05',
    group: 'SUPPLEMENTAL',
    name: 'Chính sách VAT/KKKNT cấu hình động trong Cài đặt (2026->2027) & nhận diện VAT 8%/10% khi có BVMT > 0',
    async runLocal() {
      const {
        resolveRetailFuelVatPolicy,
        splitGrossAmountForVat,
        inferVatRateLabelFromAmounts,
      } = await importApp('src/utils/tt99ComplianceEngine.js');

      // 1) Khi để trống kkkntEndDate -> sang 2027 vẫn giữ KKKNT (không ép cứng)
      const cfgContinueKkknt = {
        kkkntEffectiveDate: '2026-04-01',
        kkkntEndDate: '',
        preKkkntVatRate: 8,
        postKkkntVatRate: 10,
      };
      assert.equal(resolveRetailFuelVatPolicy('2026-03-15', cfgContinueKkknt).vatRate, 8);
      assert.equal(resolveRetailFuelVatPolicy('2026-12-31', cfgContinueKkknt).isKkknt, true);
      assert.equal(resolveRetailFuelVatPolicy('2027-01-05', cfgContinueKkknt).isKkknt, true);

      // 2) Khi Kế toán đặt kkkntEndDate = 2026-12-31 trong Cài đặt -> từ 2027-01-01 tự tách VAT 8% / 10%
      const cfgReturnVat8 = { ...cfgContinueKkknt, kkkntEndDate: '2026-12-31', postKkkntVatRate: 8 };
      assert.equal(resolveRetailFuelVatPolicy('2026-12-31', cfgReturnVat8).isKkknt, true);
      const p2027 = resolveRetailFuelVatPolicy('2027-01-01', cfgReturnVat8);
      assert.equal(p2027.isKkknt, false);
      assert.equal(p2027.vatRate, 8);
      const split = splitGrossAmountForVat(108000001, p2027);
      assert.equal(split.preTax + split.vatAmount, 108000001, 'preTax + vatAmount phải khớp đúng gross (0đ lệch)');

      // 3) Khi BVMT quay lại (2.000đ/L) + VAT 10% tính trên tiền hàng chưa BVMT -> KHÔNG nhận nhầm thành 8%
      const inferred10WithBvmt = inferVatRateLabelFromAmounts({
        preTaxAmount: 180000000,
        envTaxAmount: 20000000,
        vatAmount: 18000000,
        explicitRate: '',
      });
      assert.equal(inferred10WithBvmt, '10%');

      const inferred8WithBvmt = inferVatRateLabelFromAmounts({
        preTaxAmount: 180000000,
        envTaxAmount: 20000000,
        vatAmount: 14400000,
        explicitRate: '',
      });
      assert.equal(inferred8WithBvmt, '8%');

      assert.equal(
        inferVatRateLabelFromAmounts({ preTaxAmount: 200000000, envTaxAmount: 0, vatAmount: 0, explicitRate: 'KKKNT' }),
        'KKKNT'
      );
    },
  },
];

async function runSuite() {
  const stagingCfg = getStagingConfig();
  const reportRows = [];
  let totalFailures = 0;

  console.log('======================================================================================================');
  console.log(' BO KIEM THU BAO MAT & TOAN VEN KE TOAN CI (24 KICH BAN BAT BUOC T01-T24 + 4 KIEM SOAT BO SUNG E01-E04)');
  console.log(` Che do Staging: ${stagingCfg.ready ? 'LIVE SUPABASE STAGING ENABLED' : 'LOCAL CI + CONTRACT (CHUA BAT RUN_SUPABASE_STAGING=1)'}`);
  console.log('======================================================================================================\n');

  for (const sc of SCENARIO_DEFS) {
    let localStatus = 'PASS';
    let localErr = null;
    try {
      await sc.runLocal();
    } catch (err) {
      localStatus = 'FAIL';
      localErr = err?.message || String(err);
      totalFailures++;
    }

    let stagingStatus = sc.runStaging ? 'WAIT_STAGING' : 'N/A_CLIENT';
    let stagingNote = sc.runStaging ? 'Chưa bật RUN_SUPABASE_STAGING=1' : 'Client / Pure Engine CI';
    if (sc.runStaging && stagingCfg.ready) {
      try {
        const res = await sc.runStaging(stagingCfg);
        if (res?.skippedReason) {
          stagingStatus = 'WAIT_STAGING';
          stagingNote = res.skippedReason;
        } else {
          stagingStatus = 'PASS';
          stagingNote = 'Đạt trên Staging';
        }
      } catch (err) {
        stagingStatus = 'FAIL';
        stagingNote = err?.message || String(err);
        totalFailures++;
      }
    }

    reportRows.push({
      id: sc.id,
      group: sc.group,
      name: sc.name,
      localStatus,
      stagingStatus,
      stagingNote,
      localErr,
    });

    const badge = localStatus === 'PASS' ? '[PASS]' : '[FAIL]';
    console.log(`${badge} ${sc.id.padEnd(3)} | ${sc.name}`);
    if (localErr) console.error(`       -> Error: ${localErr}`);
    if (stagingStatus === 'FAIL') console.error(`       -> Staging Error: ${stagingNote}`);
  }

  console.log('\n------------------------------------------------------------------------------------------------------');
  console.log(' BANG TONG HOP KET QUA 24 KICH BAN CI + 4 KIEM SOAT BO SUNG');
  console.log('------------------------------------------------------------------------------------------------------');
  console.log('Ma  | Nhom         | Local  | Staging / Ghi chu');
  console.log('----+--------------+--------+------------------------------------------------------------------------');
  for (const r of reportRows) {
    console.log(
      `${r.id.padEnd(3)} | ${r.group.padEnd(12)} | ${r.localStatus.padEnd(6)} | ${r.stagingStatus} (${r.stagingNote})`
    );
  }
  console.log('------------------------------------------------------------------------------------------------------');
  const mandatoryRows = reportRows.filter((r) => r.group === 'CI_MANDATORY');
  const mandatoryPass = mandatoryRows.filter((r) => r.localStatus === 'PASS').length;
  const totalPass = reportRows.filter((r) => r.localStatus === 'PASS').length;
  console.log(`TONG KET: Bat buoc CI: ${mandatoryPass}/${mandatoryRows.length} PASS | Bo sung: ${totalPass - mandatoryPass}/${reportRows.length - mandatoryRows.length} PASS | Tong Fail: ${totalFailures}`);

  if (totalFailures > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
