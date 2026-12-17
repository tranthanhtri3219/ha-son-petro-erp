import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { getTodayVN, formatDateVN } from '../utils/vnDate';
import CurrencyInput from './CurrencyInput';
import {
  SHAREHOLDER_TX_TYPES,
  SHAREHOLDER_TX_TYPE_MAP,
  getDefaultDirectionForTxType,
  computeShareholderLedgers,
  computeSupplierExcessDisbursements,
  computeAuditOutsideCash,
  fetchShareholderTreasuryBundle,
  upsertShareholderProfile,
  deleteShareholderProfile,
  createShareholderCapitalTx,
  deleteShareholderCapitalTx,
  upsertSupplierDisbursementAudit,
  deleteSupplierDisbursementAudit,
} from '../services/shareholderTreasuryService';

const formatVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;

const BADGE_CLASSES = {
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200/70',
  blue: 'bg-blue-50 text-blue-700 border-blue-200/70',
  teal: 'bg-teal-50 text-teal-700 border-teal-200/70',
  amber: 'bg-amber-50 text-amber-700 border-amber-200/70',
  rose: 'bg-rose-50 text-rose-700 border-rose-200/70',
  purple: 'bg-purple-50 text-purple-700 border-purple-200/70',
  slate: 'bg-slate-100 text-slate-700 border-slate-200/70',
};

export default function ShareholderCapitalPanel() {
  const { userProfile } = useAuth();
  const {
    allJournalEntries = [],
    partners = [],
    openingBalances,
    systemConfig,
    logAuditEvent,
  } = useData();

  const companyId = userProfile?.company_id || null;
  const roleCode = String(userProfile?.role_code || '').toUpperCase();
  const canManage = ['DIRECTOR', 'ACCOUNTANT'].includes(roleCode);

  const bankAccounts = useMemo(() => {
    const list = systemConfig?.bankingAndCredit?.bankAccounts;
    return Array.isArray(list) ? list : [];
  }, [systemConfig]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  const [profiles, setProfiles] = useState([]);
  const [txs, setTxs] = useState([]);
  const [audits, setAudits] = useState([]);

  const [asOfDate, setAsOfDate] = useState(() => getTodayVN());
  const [txOwnerFilter, setTxOwnerFilter] = useState('ALL');
  const [txTypeFilter, setTxTypeFilter] = useState('ALL');

  // Modals
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileForm, setProfileForm] = useState({
    id: null,
    full_name: '',
    role_label: 'Cổ đông góp vốn',
    ownership_percent: 50,
    cutoff_date: getTodayVN(),
    opening_real_capital: 0,
    cutoff_bank_cash: 0,
    cutoff_inventory: 0,
    cutoff_receivables: 0,
    cutoff_savings_1281: 0,
    cutoff_payables: 0,
    cutoff_loans: 0,
    note: '',
  });

  const [txModalOpen, setTxModalOpen] = useState(false);
  const [txForm, setTxForm] = useState({
    shareholder_id: '',
    tx_date: getTodayVN(),
    tx_type: 'CAPITAL_IN',
    direction: 'IN',
    amount: 0,
    bank_account_code: '',
    related_partner_name: '',
    reference_no: '',
    note: '',
  });

  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [auditForm, setAuditForm] = useState({
    id: null,
    partner_id: null,
    partner_code: '',
    partner_name: '',
    as_of_date: getTodayVN(),
    total_bank_paid_and_disbursed: 0,
    total_invoiced_amount: 0,
    supplier_confirmed_deposit: 0,
    cash_refunded_to_owner: 0,
    savings_deposited_amount: 0,
    owner_shareholder_id: '',
    also_post_owner_tx: false,
    note: '',
  });

  const flashNotice = (msg) => {
    setNoticeMsg(msg);
    setTimeout(() => setNoticeMsg(''), 4500);
  };

  const loadData = useCallback(async () => {
    if (!companyId || !canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg('');
    try {
      const bundle = await fetchShareholderTreasuryBundle(companyId);
      setProfiles(bundle.profiles);
      setTxs(bundle.txs);
      setAudits(bundle.audits);
    } catch (e) {
      setErrorMsg(e?.message || 'Không thể tải dữ liệu Sổ Vốn Thực 2 Sếp.');
    } finally {
      setLoading(false);
    }
  }, [companyId, canManage]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const { rows: ledgerRows, summary: ledgerSummary } = useMemo(
    () => computeShareholderLedgers(profiles, txs),
    [profiles, txs]
  );

  const profileNameMap = useMemo(
    () => Object.fromEntries(profiles.map((p) => [String(p.id), p.full_name])),
    [profiles]
  );

  const liveSupplierExcess = useMemo(
    () =>
      computeSupplierExcessDisbursements({
        journalEntries: allJournalEntries,
        partners,
        openingBalances,
        asOfDate,
      }),
    [allJournalEntries, partners, openingBalances, asOfDate]
  );

  const filteredTxs = useMemo(() => {
    return txs.filter((t) => {
      if (txOwnerFilter !== 'ALL' && String(t.shareholder_id) !== String(txOwnerFilter)) {
        return false;
      }
      if (txTypeFilter !== 'ALL' && t.tx_type !== txTypeFilter) {
        return false;
      }
      return true;
    });
  }, [txs, txOwnerFilter, txTypeFilter]);

  const auditPreview = useMemo(
    () =>
      computeAuditOutsideCash({
        totalBankPaidAndDisbursed: auditForm.total_bank_paid_and_disbursed,
        totalInvoicedAmount: auditForm.total_invoiced_amount,
        supplierConfirmedDeposit: auditForm.supplier_confirmed_deposit,
        cashRefundedToOwner: auditForm.cash_refunded_to_owner,
        savingsDepositedAmount: auditForm.savings_deposited_amount,
      }),
    [auditForm]
  );

  if (!canManage) {
    return (
      <div className="bg-white rounded-2xl border border-slate-100/80 p-8 text-center">
        <p className="text-sm font-semibold text-slate-700">
          Phân hệ Sổ Vốn Thực Cổ Đông chỉ dành cho Giám đốc (DIRECTOR) và Kế toán trưởng (ACCOUNTANT).
        </p>
      </div>
    );
  }

  const openCreateProfile = () => {
    setProfileForm({
      id: null,
      full_name: '',
      role_label: profiles.length === 0 ? 'Sếp sáng lập (Góp vốn 1)' : 'Sếp đồng góp vốn',
      ownership_percent: 50,
      cutoff_date: getTodayVN(),
      opening_real_capital: 0,
      cutoff_bank_cash: 0,
      cutoff_inventory: 0,
      cutoff_receivables: 0,
      cutoff_savings_1281: 0,
      cutoff_payables: 0,
      cutoff_loans: 0,
      note: '',
    });
    setProfileModalOpen(true);
  };

  const openEditProfile = (p) => {
    const bd = p.cutoff_breakdown || {};
    setProfileForm({
      id: p.id,
      full_name: p.full_name || '',
      role_label: p.role_label || 'Cổ đông góp vốn',
      ownership_percent: Number(p.ownership_percent ?? 50),
      cutoff_date: p.cutoff_date || getTodayVN(),
      opening_real_capital: Number(p.opening_real_capital || 0),
      cutoff_bank_cash: Number(bd.bank_cash || 0),
      cutoff_inventory: Number(bd.inventory_value || 0),
      cutoff_receivables: Number(bd.receivables_131 || 0),
      cutoff_savings_1281: Number(bd.savings_1281 || 0),
      cutoff_payables: Number(bd.payables_331 || 0),
      cutoff_loans: Number(bd.bank_loans_341 || 0),
      note: p.note || '',
    });
    setProfileModalOpen(true);
  };

  const applyBreakdownToOpening = () => {
    const computed =
      Number(profileForm.cutoff_bank_cash || 0) +
      Number(profileForm.cutoff_inventory || 0) +
      Number(profileForm.cutoff_receivables || 0) +
      Number(profileForm.cutoff_savings_1281 || 0) -
      Number(profileForm.cutoff_payables || 0) -
      Number(profileForm.cutoff_loans || 0);
    setProfileForm((prev) => ({ ...prev, opening_real_capital: Math.round(computed) }));
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg('');
    try {
      await upsertShareholderProfile({
        id: profileForm.id,
        company_id: companyId,
        full_name: profileForm.full_name,
        role_label: profileForm.role_label,
        ownership_percent: Number(profileForm.ownership_percent || 0),
        cutoff_date: profileForm.cutoff_date,
        opening_real_capital: Number(profileForm.opening_real_capital || 0),
        cutoff_breakdown: {
          bank_cash: Number(profileForm.cutoff_bank_cash || 0),
          inventory_value: Number(profileForm.cutoff_inventory || 0),
          receivables_131: Number(profileForm.cutoff_receivables || 0),
          savings_1281: Number(profileForm.cutoff_savings_1281 || 0),
          payables_331: Number(profileForm.cutoff_payables || 0),
          bank_loans_341: Number(profileForm.cutoff_loans || 0),
        },
        note: profileForm.note,
        created_by: userProfile?.id || null,
      });
      if (typeof logAuditEvent === 'function') {
        logAuditEvent({
          action: profileForm.id ? 'UPDATE_SHAREHOLDER_PROFILE' : 'CREATE_SHAREHOLDER_PROFILE',
          module: 'SHAREHOLDER_CAPITAL',
          details: `${profileForm.full_name} — Vốn thực Cut-off: ${formatVnd(profileForm.opening_real_capital)}`,
        });
      }
      setProfileModalOpen(false);
      await loadData();
      flashNotice('Đã lưu hồ sơ vốn thực cổ đông lên Supabase.');
    } catch (err) {
      setErrorMsg(err?.message || 'Không thể lưu hồ sơ cổ đông.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProfile = async (p) => {
    if (!window.confirm(`Xóa hồ sơ cổ đông "${p.full_name}" và toàn bộ dòng tiền gắn với hồ sơ này?`)) {
      return;
    }
    setSaving(true);
    setErrorMsg('');
    try {
      await deleteShareholderProfile(p.id, companyId);
      await loadData();
      flashNotice(`Đã xóa hồ sơ "${p.full_name}".`);
    } catch (err) {
      setErrorMsg(err?.message || 'Không thể xóa hồ sơ cổ đông.');
    } finally {
      setSaving(false);
    }
  };

  const openCreateTx = (preselectedOwnerId = '') => {
    setTxForm({
      shareholder_id: preselectedOwnerId || profiles[0]?.id || '',
      tx_date: getTodayVN(),
      tx_type: 'CAPITAL_IN',
      direction: 'IN',
      amount: 0,
      bank_account_code: '',
      related_partner_name: '',
      reference_no: '',
      note: '',
    });
    setTxModalOpen(true);
  };

  const handleSaveTx = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg('');
    try {
      await createShareholderCapitalTx({
        company_id: companyId,
        shareholder_id: txForm.shareholder_id,
        tx_date: txForm.tx_date,
        tx_type: txForm.tx_type,
        direction: txForm.direction,
        amount: txForm.amount,
        bank_account_code: txForm.bank_account_code,
        related_partner_name: txForm.related_partner_name,
        reference_no: txForm.reference_no,
        note: txForm.note,
        created_by: userProfile?.id || null,
        created_by_name: userProfile?.full_name || '',
      });
      setTxModalOpen(false);
      await loadData();
      flashNotice('Đã ghi nhận dòng tiền vào Sổ Vốn Thực Cổ Đông.');
    } catch (err) {
      setErrorMsg(err?.message || 'Không thể lưu dòng tiền cổ đông.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTx = async (tx) => {
    if (!window.confirm('Xóa dòng phát sinh này khỏi Sổ Vốn Thực?')) return;
    setSaving(true);
    setErrorMsg('');
    try {
      await deleteShareholderCapitalTx(tx.id, companyId);
      await loadData();
      flashNotice('Đã xóa dòng phát sinh vốn.');
    } catch (err) {
      setErrorMsg(err?.message || 'Không thể xóa dòng phát sinh.');
    } finally {
      setSaving(false);
    }
  };

  const openAuditFromLedgerRow = (row) => {
    setAuditForm({
      id: null,
      partner_id: row.partner_id || null,
      partner_code: row.partner_code || '',
      partner_name: row.partner_name || '',
      as_of_date: asOfDate || getTodayVN(),
      total_bank_paid_and_disbursed: Number(row.totalDebit331 || 0),
      total_invoiced_amount: Number(row.totalCredit331 || 0),
      supplier_confirmed_deposit: 0,
      cash_refunded_to_owner: 0,
      savings_deposited_amount: 0,
      owner_shareholder_id: profiles[0]?.id || '',
      also_post_owner_tx: false,
      note: '',
    });
    setAuditModalOpen(true);
  };

  const openEditAudit = (a) => {
    setAuditForm({
      id: a.id,
      partner_id: a.partner_id || null,
      partner_code: a.partner_code || '',
      partner_name: a.partner_name || '',
      as_of_date: a.as_of_date || getTodayVN(),
      total_bank_paid_and_disbursed: Number(a.total_bank_paid_and_disbursed || 0),
      total_invoiced_amount: Number(a.total_invoiced_amount || 0),
      supplier_confirmed_deposit: Number(a.supplier_confirmed_deposit || 0),
      cash_refunded_to_owner: Number(a.cash_refunded_to_owner || 0),
      savings_deposited_amount: Number(a.savings_deposited_amount || 0),
      owner_shareholder_id: a.owner_shareholder_id || '',
      also_post_owner_tx: false,
      note: a.note || '',
    });
    setAuditModalOpen(true);
  };

  const handleSaveAudit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg('');
    try {
      await upsertSupplierDisbursementAudit({
        ...auditForm,
        company_id: companyId,
        created_by: userProfile?.id || null,
        created_by_name: userProfile?.full_name || '',
      });

      // Tùy chọn: Đồng thời ghi vào Sổ Công nợ của Sếp nếu người dùng tick chọn
      if (auditForm.also_post_owner_tx && auditForm.owner_shareholder_id) {
        if (Number(auditForm.cash_refunded_to_owner || 0) > 0) {
          await createShareholderCapitalTx({
            company_id: companyId,
            shareholder_id: auditForm.owner_shareholder_id,
            tx_date: auditForm.as_of_date,
            tx_type: 'SUPPLIER_REFUND_CASH',
            direction: 'OUT',
            amount: Number(auditForm.cash_refunded_to_owner),
            related_partner_name: auditForm.partner_name,
            note: `Đối chiếu giải ngân thừa NCC ${auditForm.partner_name} (tiền mặt NCC hoàn đưa Sếp). ${auditForm.note || ''}`.trim(),
            created_by: userProfile?.id || null,
            created_by_name: userProfile?.full_name || '',
          });
        }
        if (Number(auditForm.savings_deposited_amount || 0) > 0) {
          await createShareholderCapitalTx({
            company_id: companyId,
            shareholder_id: auditForm.owner_shareholder_id,
            tx_date: auditForm.as_of_date,
            tx_type: 'SAVINGS_HOLD',
            direction: 'OUT',
            amount: Number(auditForm.savings_deposited_amount),
            related_partner_name: auditForm.partner_name,
            note: `Gửi tiết kiệm từ nguồn giải ngân dư NCC ${auditForm.partner_name}. ${auditForm.note || ''}`.trim(),
            created_by: userProfile?.id || null,
            created_by_name: userProfile?.full_name || '',
          });
        }
      }

      setAuditModalOpen(false);
      await loadData();
      flashNotice('Đã lưu biên bản đối chiếu tiền giải ngân dư NCC lên Supabase.');
    } catch (err) {
      setErrorMsg(err?.message || 'Không thể lưu biên bản truy vết NCC.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAudit = async (a) => {
    if (!window.confirm(`Xóa biên bản truy vết NCC "${a.partner_name}"?`)) return;
    setSaving(true);
    setErrorMsg('');
    try {
      await deleteSupplierDisbursementAudit(a.id, companyId);
      await loadData();
      flashNotice('Đã xóa biên bản truy vết NCC.');
    } catch (err) {
      setErrorMsg(err?.message || 'Không thể xóa biên bản truy vết NCC.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Thanh tiêu đề & hành động */}
      <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-base font-bold text-slate-900">
            Sổ Vốn Thực Cổ Đông & Truy Vết Giải Ngân Dư
          </h2>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600">
            Sổ quản trị nội bộ • Tách biệt hoàn toàn Sổ thuế TT99
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition cursor-pointer"
          >
            Làm mới
          </button>
          <button
            type="button"
            onClick={openCreateProfile}
            className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 transition cursor-pointer"
          >
            + Thêm Sếp / Cổ đông
          </button>
          <button
            type="button"
            onClick={() => openCreateTx('')}
            disabled={profiles.length === 0}
            className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 transition cursor-pointer"
          >
            + Ghi nhận dòng tiền Sếp
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-medium text-rose-700 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="font-bold cursor-pointer">
            ×
          </button>
        </div>
      )}

      {noticeMsg && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-700">
          {noticeMsg}
        </div>
      )}

      {/* 4 thẻ KPI tổng hợp vốn thực */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5">
          <p className="text-xs font-medium text-slate-500">Tổng Vốn Thực Cổ Đông Hiện Có</p>
          <p className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
            {formatVnd(ledgerSummary.totalNetRealCapital)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
            Cut-off: {formatVnd(ledgerSummary.totalOpeningRealCapital)}
          </p>
        </div>

        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5">
          <p className="text-xs font-medium text-slate-500">Tổng Đã Đưa Vào (Góp / Vay TSĐB / Chi hộ)</p>
          <p className="text-2xl font-bold text-emerald-600 tabular-nums mt-1.5">
            +{formatVnd(ledgerSummary.totalIn)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
            Trong đó vay TSĐB: {formatVnd(ledgerSummary.totalLoanCollateralIn)}
          </p>
        </div>

        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5">
          <p className="text-xs font-medium text-slate-500">Tiền NCC Hoàn / Đã Rút Mặt</p>
          <p className="text-2xl font-bold text-amber-600 tabular-nums mt-1.5">
            -{formatVnd(ledgerSummary.totalOut)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
            NCC hoàn đưa Sếp: {formatVnd(ledgerSummary.totalSupplierRefundHeld)}
          </p>
        </div>

        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5">
          <p className="text-xs font-medium text-slate-500">Tiền Gửi Tiết Kiệm Đang Cầm Ngoài</p>
          <p className="text-2xl font-bold text-slate-800 tabular-nums mt-1.5">
            {formatVnd(ledgerSummary.totalNetSavingsHeld)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            Đối chiếu với sổ tiết kiệm 1281 / cá nhân
          </p>
        </div>
      </div>

      {/* Khối 1: Thẻ chi tiết từng Sếp */}
      <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">
            1. Biên Bản Chốt Vốn Thực (Cut-off) & Số Dư Từng Sếp
          </h3>
          <span className="text-xs text-slate-400">
            Không tính 10 tỷ tiền mặt ảo trên sổ thuế
          </span>
        </div>

        {loading ? (
          <p className="text-xs text-slate-400 py-6 text-center">Đang tải dữ liệu từ Supabase...</p>
        ) : ledgerRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-700">
              Chưa có hồ sơ Sếp / Cổ đông nào được chốt mốc Cut-off
            </p>
            <p className="text-xs text-slate-500 max-w-xl mx-auto">
              Bấm nút bên dưới để khai báo 2 Sếp góp vốn và nhập mốc vốn thực tại ngày Sếp mới tham gia
              (chỉ tính Tiền thật trong 4 TK ngân hàng + Tồn kho thực tế + Tiết kiệm − Nợ vay/NCC).
            </p>
            <button
              type="button"
              onClick={openCreateProfile}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-600 text-white hover:bg-teal-700 transition cursor-pointer"
            >
              + Khai báo Sếp / Cổ đông đầu tiên
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {ledgerRows.map((row) => (
              <div
                key={row.id}
                className="rounded-2xl border border-slate-100 bg-slate-50/50 p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">{row.full_name}</span>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-teal-50 text-teal-700">
                        {Number(row.ownership_percent || 0)}% cổ phần
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {row.role_label} • Mốc Cut-off: {formatDateVN(row.cutoff_date)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openCreateTx(row.id)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
                    >
                      + Phát sinh
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditProfile(row)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      Sửa
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteProfile(row)}
                      className="px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-600 hover:bg-rose-50 cursor-pointer"
                    >
                      Xóa
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-200/70">
                  <div>
                    <p className="text-[11px] text-slate-500">Vốn Cut-off</p>
                    <p className="text-xs font-bold text-slate-800 tabular-nums mt-0.5">
                      {formatVnd(row.openingRealCapital)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Đưa vào (+)</p>
                    <p className="text-xs font-bold text-emerald-600 tabular-nums mt-0.5">
                      +{formatVnd(row.totalIn)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Rút / Cầm ngoài (−)</p>
                    <p className="text-xs font-bold text-rose-600 tabular-nums mt-0.5">
                      -{formatVnd(row.totalOut)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Vốn thực hiện có</p>
                    <p className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                      {formatVnd(row.netRealCapital)}
                    </p>
                  </div>
                </div>

                {(row.totalLoanCollateralIn > 0 ||
                  row.totalSupplierRefundHeld > 0 ||
                  row.netSavingsHeld > 0 ||
                  row.note) && (
                  <div className="text-[11px] text-slate-600 bg-white rounded-xl px-3 py-2 border border-slate-100 space-y-1">
                    {row.totalLoanCollateralIn > 0 && (
                      <p className="tabular-nums">
                        • Vay NH bằng tài sản đảm bảo nộp vào Cty:{' '}
                        <b>{formatVnd(row.totalLoanCollateralIn)}</b>
                      </p>
                    )}
                    {row.totalSupplierRefundHeld > 0 && (
                      <p className="tabular-nums text-rose-700">
                        • Tiền mặt NCC hoàn giải ngân dư đang cầm:{' '}
                        <b>{formatVnd(row.totalSupplierRefundHeld)}</b>
                      </p>
                    )}
                    {row.netSavingsHeld > 0 && (
                      <p className="tabular-nums text-purple-700">
                        • Tiền gửi tiết kiệm đang giữ ngoài:{' '}
                        <b>{formatVnd(row.netSavingsHeld)}</b>
                      </p>
                    )}
                    {row.note && <p className="text-slate-500">Ghi chú: {row.note}</p>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Khối 2: Truy vết tiền giải ngân dư tại NCC (tự động từ Sổ Cái 331) */}
      <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              2. Truy Vết Tiền Giải Ngân Dư Tại Nhà Cung Cấp (Tự động từ Sổ Cái TK 331)
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500">Tính đến ngày:</span>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 bg-white"
            />
            <button
              type="button"
              onClick={() =>
                openAuditFromLedgerRow({
                  partner_id: null,
                  partner_code: '',
                  partner_name: '',
                  totalDebit331: 0,
                  totalCredit331: 0,
                })
              }
              className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-800 text-white hover:bg-slate-900 cursor-pointer"
            >
              + Nhập đối chiếu thủ công
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-slate-400 border-b border-slate-100">
                <th className="text-left font-medium pb-2.5 pr-3">Nhà cung cấp</th>
                <th className="text-right font-medium pb-2.5 px-3">Tổng CK & Giải ngân (Nợ 331)</th>
                <th className="text-right font-medium pb-2.5 px-3">Tổng HĐ Mua vào (Có 331)</th>
                <th className="text-right font-medium pb-2.5 px-3">Tiền vượt HĐ (Giải ngân dư)</th>
                <th className="text-right font-medium pb-2.5 px-3">Còn nợ NCC</th>
                <th className="text-right font-medium pb-2.5 pl-3">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {liveSupplierExcess.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-5 text-center text-slate-400">
                    Chưa có phát sinh TK 331 đã ghi sổ tính đến {formatDateVN(asOfDate)}.
                  </td>
                </tr>
              ) : (
                liveSupplierExcess.slice(0, 15).map((row) => (
                  <tr key={`${row.partner_id || row.partner_code}`} className="hover:bg-slate-50/60">
                    <td className="py-2.5 pr-3">
                      <p className="font-semibold text-slate-800">{row.partner_name}</p>
                      <p className="text-[11px] text-slate-400">{row.partner_code}</p>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-medium text-slate-700">
                      {formatVnd(row.totalDebit331)}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-slate-600">
                      {formatVnd(row.totalCredit331)}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-bold">
                      {row.excessOverInvoice > 0 ? (
                        <span className="text-rose-600">{formatVnd(row.excessOverInvoice)}</span>
                      ) : (
                        <span className="text-slate-400">0 ₫</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-slate-700">
                      {formatVnd(row.payableRemaining)}
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      <button
                        type="button"
                        onClick={() => openAuditFromLedgerRow(row)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-teal-50 text-teal-700 hover:bg-teal-100 cursor-pointer"
                      >
                        Lập đối chiếu
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Lịch sử biên bản truy vết đã lưu Supabase */}
        {audits.length > 0 && (
          <div className="pt-3 border-t border-slate-100 space-y-2.5">
            <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wide">
              Biên bản truy vết tiền giải ngân dư đã lưu ({audits.length})
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-100">
                    <th className="text-left font-medium pb-2 pr-3">Ngày chốt / NCC</th>
                    <th className="text-right font-medium pb-2 px-2">Giải ngân dư</th>
                    <th className="text-right font-medium pb-2 px-2">Cọc còn tại NCC</th>
                    <th className="text-right font-medium pb-2 px-2">NCC hoàn đưa Sếp</th>
                    <th className="text-right font-medium pb-2 px-2">Đã gửi tiết kiệm</th>
                    <th className="text-right font-medium pb-2 px-2">Chưa giải trình ngoài</th>
                    <th className="text-right font-medium pb-2 pl-2">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {audits.map((a) => {
                    const excess = Math.max(
                      0,
                      Number(a.total_bank_paid_and_disbursed || 0) -
                        Number(a.total_invoiced_amount || 0)
                    );
                    const unacc = Number(a.unaccounted_outside_cash || 0);
                    return (
                      <tr key={a.id} className="hover:bg-slate-50/60">
                        <td className="py-2.5 pr-3">
                          <p className="font-semibold text-slate-800">{a.partner_name}</p>
                          <p className="text-[11px] text-slate-400">
                            {formatDateVN(a.as_of_date)}
                            {a.owner_shareholder_id && profileNameMap[String(a.owner_shareholder_id)]
                              ? ` • Gắn: ${profileNameMap[String(a.owner_shareholder_id)]}`
                              : ''}
                          </p>
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums font-semibold text-slate-800">
                          {formatVnd(excess)}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-slate-600">
                          {formatVnd(a.supplier_confirmed_deposit)}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-amber-700 font-medium">
                          {formatVnd(a.cash_refunded_to_owner)}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-purple-700 font-medium">
                          {formatVnd(a.savings_deposited_amount)}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums font-bold">
                          <span className={unacc !== 0 ? 'text-rose-600' : 'text-emerald-600'}>
                            {formatVnd(unacc)}
                          </span>
                        </td>
                        <td className="py-2.5 pl-2 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openEditAudit(a)}
                            className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            Sửa
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteAudit(a)}
                            className="text-[11px] font-semibold text-rose-600 hover:text-rose-800 cursor-pointer"
                          >
                            Xóa
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Khối 3: Sổ chi tiết dòng tiền từng Sếp */}
      <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-slate-900">
            3. Sổ Chi Tiết Dòng Tiền Cổ Đông ({filteredTxs.length} giao dịch)
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={txOwnerFilter}
              onChange={(e) => setTxOwnerFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="ALL">Tất cả Sếp / Cổ đông</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                </option>
              ))}
            </select>
            <select
              value={txTypeFilter}
              onChange={(e) => setTxTypeFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="ALL">Tất cả loại giao dịch</option>
              {SHAREHOLDER_TX_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-slate-400 border-b border-slate-100">
                <th className="text-left font-medium pb-2.5 pr-3">Ngày</th>
                <th className="text-left font-medium pb-2.5 px-3">Sếp / Cổ đông</th>
                <th className="text-left font-medium pb-2.5 px-3">Loại phát sinh</th>
                <th className="text-left font-medium pb-2.5 px-3">TK NH / NCC / Ghi chú</th>
                <th className="text-right font-medium pb-2.5 px-3">Tăng vốn (+)</th>
                <th className="text-right font-medium pb-2.5 px-3">Giảm / Cầm ngoài (−)</th>
                <th className="text-right font-medium pb-2.5 pl-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredTxs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-slate-400">
                    Chưa có giao dịch vốn cổ đông nào theo bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                filteredTxs.map((tx) => {
                  const meta = SHAREHOLDER_TX_TYPE_MAP[tx.tx_type] || {
                    label: tx.tx_type,
                    badgeTone: 'slate',
                  };
                  const dir = String(tx.direction || 'IN').toUpperCase();
                  return (
                    <tr key={tx.id} className="hover:bg-slate-50/60">
                      <td className="py-2.5 pr-3 whitespace-nowrap text-slate-600 tabular-nums">
                        {formatDateVN(tx.tx_date)}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-slate-800 whitespace-nowrap">
                        {profileNameMap[String(tx.shareholder_id)] || '—'}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-lg border text-[11px] font-medium ${
                            BADGE_CLASSES[meta.badgeTone] || BADGE_CLASSES.slate
                          }`}
                        >
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 max-w-xs">
                        <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-500">
                          {tx.bank_account_code && (
                            <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">
                              {tx.bank_account_code}
                            </span>
                          )}
                          {tx.related_partner_name && <span>NCC: {tx.related_partner_name}</span>}
                          {tx.reference_no && <span>CT: {tx.reference_no}</span>}
                        </div>
                        {tx.note && <p className="text-slate-700 mt-0.5">{tx.note}</p>}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-emerald-600">
                        {dir === 'IN' ? `+${formatVnd(tx.amount)}` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-rose-600">
                        {dir === 'OUT' ? `-${formatVnd(tx.amount)}` : '—'}
                      </td>
                      <td className="py-2.5 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteTx(tx)}
                          className="text-[11px] font-semibold text-rose-600 hover:text-rose-800 cursor-pointer"
                        >
                          Xóa
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL 1: THÊM / SỬA HỒ SƠ SẾP & MỐC CUT-OFF */}
      {profileModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProfile}
            className="bg-white rounded-2xl shadow-xl border border-slate-100 w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {profileForm.id ? 'Cập nhật hồ sơ Sếp / Mốc Cut-off' : 'Khai báo Sếp / Cổ đông mới'}
              </h3>
              <button
                type="button"
                onClick={() => setProfileModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 text-lg cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Họ tên Sếp / Cổ đông *
                </label>
                <input
                  type="text"
                  required
                  value={profileForm.full_name}
                  onChange={(e) => setProfileForm((p) => ({ ...p, full_name: e.target.value }))}
                  placeholder="VD: Sếp A (Sáng lập)"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Vai trò</label>
                <input
                  type="text"
                  value={profileForm.role_label}
                  onChange={(e) => setProfileForm((p) => ({ ...p, role_label: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tỷ lệ cổ phần (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={profileForm.ownership_percent}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, ownership_percent: e.target.value }))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Ngày chốt mốc Cut-off *
                </label>
                <input
                  type="date"
                  required
                  value={profileForm.cutoff_date}
                  onChange={(e) => setProfileForm((p) => ({ ...p, cutoff_date: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
            </div>

            {/* Khung hỗ trợ tự cộng bảng chi tiết tài sản thực tại ngày Cut-off */}
            <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700">
                  Bảng kê tài sản thực tại ngày Cut-off (tùy chọn — bỏ qua tiền mặt ảo 10 tỷ)
                </span>
                <button
                  type="button"
                  onClick={applyBreakdownToOpening}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
                >
                  Tính sang Vốn Cut-off
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {[
                  ['cutoff_bank_cash', '+ Tiền thật NH (1121)'],
                  ['cutoff_inventory', '+ Tồn kho thực (156)'],
                  ['cutoff_receivables', '+ Phải thu thật (131)'],
                  ['cutoff_savings_1281', '+ Sổ tiết kiệm (1281)'],
                  ['cutoff_payables', '− Phải trả NCC (331)'],
                  ['cutoff_loans', '− Dư nợ vay NH (341)'],
                ].map(([field, label]) => (
                  <div key={field}>
                    <label className="block text-[11px] text-slate-600 mb-0.5">{label}</label>
                    <CurrencyInput
                      value={profileForm[field]}
                      onChange={(val) => setProfileForm((p) => ({ ...p, [field]: val }))}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-right tabular-nums bg-white"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Vốn thực chốt tại ngày Cut-off (VNĐ) *
              </label>
              <CurrencyInput
                value={profileForm.opening_real_capital}
                onChange={(val) => setProfileForm((p) => ({ ...p, opening_real_capital: val }))}
                className="w-full px-3 py-2 rounded-xl border border-teal-300 text-sm font-bold text-slate-900 text-right tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Ghi chú biên bản</label>
              <textarea
                rows={2}
                value={profileForm.note}
                onChange={(e) => setProfileForm((p) => ({ ...p, note: e.target.value }))}
                placeholder="VD: Đã loại trừ 10,65 tỷ tiền mặt sổ thuế; giữ lại tài sản thực tế bàn giao."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setProfileModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Đang lưu...' : 'Lưu hồ sơ lên Supabase'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 2: GHI NHẬN PHÁT SINH DÒNG TIỀN SẾP */}
      {txModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveTx}
            className="bg-white rounded-2xl shadow-xl border border-slate-100 w-full max-w-lg p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Ghi nhận Dòng tiền Sếp / Cổ đông</h3>
              <button
                type="button"
                onClick={() => setTxModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 text-lg cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Chọn Sếp / Cổ đông *
                </label>
                <select
                  required
                  value={txForm.shareholder_id}
                  onChange={(e) => setTxForm((p) => ({ ...p, shareholder_id: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 bg-white"
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Ngày phát sinh *</label>
                <input
                  type="date"
                  required
                  value={txForm.tx_date}
                  onChange={(e) => setTxForm((p) => ({ ...p, tx_date: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Loại nghiệp vụ *</label>
              <select
                value={txForm.tx_type}
                onChange={(e) => {
                  const nextType = e.target.value;
                  setTxForm((p) => ({
                    ...p,
                    tx_type: nextType,
                    direction: getDefaultDirectionForTxType(nextType),
                  }));
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 bg-white"
              >
                {SHAREHOLDER_TX_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.defaultDirection === 'IN' ? '(+) ' : '(−) '}
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            {txForm.tx_type === 'ADJUSTMENT' && (
              <div className="flex items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={txForm.direction === 'IN'}
                    onChange={() => setTxForm((p) => ({ ...p, direction: 'IN' }))}
                  />
                  Tăng vốn thực (+)
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={txForm.direction === 'OUT'}
                    onChange={() => setTxForm((p) => ({ ...p, direction: 'OUT' }))}
                  />
                  Giảm vốn / Cầm ngoài (−)
                </label>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Số tiền (VNĐ) *</label>
                <CurrencyInput
                  value={txForm.amount}
                  onChange={(val) => setTxForm((p) => ({ ...p, amount: val }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-bold text-right tabular-nums text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tài khoản NH liên quan
                </label>
                <select
                  value={txForm.bank_account_code}
                  onChange={(e) => setTxForm((p) => ({ ...p, bank_account_code: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 bg-white"
                >
                  <option value="">-- Không chọn / Tiền mặt --</option>
                  {bankAccounts.map((b) => (
                    <option key={b.account_code || b.code} value={b.account_code || b.code}>
                      {b.account_code || b.code} — {b.bank_name || b.name}
                    </option>
                  ))}
                  <option value="1281">1281 — Tiền gửi tiết kiệm có kỳ hạn</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  NCC / Ngân hàng liên quan
                </label>
                <input
                  type="text"
                  value={txForm.related_partner_name}
                  onChange={(e) =>
                    setTxForm((p) => ({ ...p, related_partner_name: e.target.value }))
                  }
                  placeholder="VD: ACB giải ngân -> MB, Petrolimex..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Số chứng từ / Khế ước
                </label>
                <input
                  type="text"
                  value={txForm.reference_no}
                  onChange={(e) => setTxForm((p) => ({ ...p, reference_no: e.target.value }))}
                  placeholder="VD: KU-ACB-01"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Diễn giải chi tiết</label>
              <textarea
                rows={2}
                value={txForm.note}
                onChange={(e) => setTxForm((p) => ({ ...p, note: e.target.value }))}
                placeholder="VD: Sếp mới đem tài sản thế chấp vay ACB 2 tỷ nộp vào MB Bank phục vụ nhập hàng."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTxModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Đang lưu...' : 'Lưu giao dịch'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 3: ĐỐI CHIẾU TIỀN GIẢI NGÂN DƯ TẠI NCC */}
      {auditModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveAudit}
            className="bg-white rounded-2xl shadow-xl border border-slate-100 w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Đối chiếu Tiền Giải Ngân Dư Tại Nhà Cung Cấp
              </h3>
              <button
                type="button"
                onClick={() => setAuditModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 text-lg cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tên Nhà cung cấp *
                </label>
                <input
                  type="text"
                  required
                  value={auditForm.partner_name}
                  onChange={(e) => setAuditForm((p) => ({ ...p, partner_name: e.target.value }))}
                  placeholder="VD: Công ty Xăng dầu Khu vực II (Petrolimex)"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Ngày đối chiếu *</label>
                <input
                  type="date"
                  required
                  value={auditForm.as_of_date}
                  onChange={(e) => setAuditForm((p) => ({ ...p, as_of_date: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  1. Tổng đã CK & Giải ngân trả NCC (Nợ 331)
                </label>
                <CurrencyInput
                  value={auditForm.total_bank_paid_and_disbursed}
                  onChange={(val) =>
                    setAuditForm((p) => ({ ...p, total_bank_paid_and_disbursed: val }))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-right tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  2. Tổng Hóa đơn mua hàng NCC (Có 331)
                </label>
                <CurrencyInput
                  value={auditForm.total_invoiced_amount}
                  onChange={(val) => setAuditForm((p) => ({ ...p, total_invoiced_amount: val }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-right tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  3. Tiền cọc NCC xác nhận còn giữ lại
                </label>
                <CurrencyInput
                  value={auditForm.supplier_confirmed_deposit}
                  onChange={(val) =>
                    setAuditForm((p) => ({ ...p, supplier_confirmed_deposit: val }))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-right tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  4. Tiền mặt NCC hoàn đã đưa trực tiếp cho Sếp
                </label>
                <CurrencyInput
                  value={auditForm.cash_refunded_to_owner}
                  onChange={(val) => setAuditForm((p) => ({ ...p, cash_refunded_to_owner: val }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-right tabular-nums"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  5. Tiền đã đưa vào Sổ tiết kiệm (VD: 1 tỷ gửi lấy lãi)
                </label>
                <CurrencyInput
                  value={auditForm.savings_deposited_amount}
                  onChange={(val) => setAuditForm((p) => ({ ...p, savings_deposited_amount: val }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-right tabular-nums"
                />
              </div>
            </div>

            {/* Kết quả truy vết tự động */}
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 grid grid-cols-2 gap-3 text-xs">
              <div>
                <p className="text-slate-500">Chênh lệch giải ngân vượt HĐ (1 − 2)</p>
                <p className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                  {formatVnd(auditPreview.excessOverInvoice)}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Tiền thừa CHƯA GIẢI TRÌNH ở ngoài</p>
                <p
                  className={`text-sm font-bold tabular-nums mt-0.5 ${
                    auditPreview.unaccountedOutsideCash !== 0
                      ? 'text-rose-600'
                      : 'text-emerald-600'
                  }`}
                >
                  {formatVnd(auditPreview.unaccountedOutsideCash)}
                </p>
              </div>
            </div>

            {profiles.length > 0 && (
              <div className="space-y-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Gắn trách nhiệm đối chiếu cho Sếp
                  </label>
                  <select
                    value={auditForm.owner_shareholder_id}
                    onChange={(e) =>
                      setAuditForm((p) => ({ ...p, owner_shareholder_id: e.target.value }))
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    <option value="">-- Chưa gắn Sếp cụ thể --</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name}
                      </option>
                    ))}
                  </select>
                </div>

                {!auditForm.id && auditForm.owner_shareholder_id && (
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={auditForm.also_post_owner_tx}
                      onChange={(e) =>
                        setAuditForm((p) => ({ ...p, also_post_owner_tx: e.target.checked }))
                      }
                    />
                    Đồng thời đẩy mục (4) & (5) vào Sổ Dòng tiền của Sếp đã chọn
                  </label>
                )}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Ghi chú đối chiếu</label>
              <textarea
                rows={2}
                value={auditForm.note}
                onChange={(e) => setAuditForm((p) => ({ ...p, note: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAuditModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Đang lưu...' : 'Lưu biên bản truy vết'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
