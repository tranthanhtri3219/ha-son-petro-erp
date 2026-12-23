import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { getTodayVN, getLastDayOfMonth } from '../utils/vnDate.js';
import { DEFAULT_LEGAL_REFERENCES, resolveEffectiveCitRate } from '../utils/tt99ComplianceEngine.js';
import { sameStationId, normalizeOwnershipType, normalizeStationRegionZone } from './stationInfrastructureService.js';
import {
  ATTACHMENT_FOLDERS,
  BRANDING_STORAGE_BUCKET,
  deletePrivateAttachment,
  isForbiddenClientBlobOrDataUri,
  isSafeStorageObjectPath,
  uploadPrivateAttachment,
} from './serviceUtils.js';
import {
  DEFAULT_PAYROLL_POLICY_2026,
  resolvePayrollPolicy,
  fetchAttendanceByMonth,
  fetchEmployeesDirectory,
  fetchPayrollByMonth,
} from './hrPayrollService.js';
import { postPeriodOrAdjustmentVoucherRemote } from './accountingPersistenceService.js';

const MAX_BRANDING_BYTES = 2 * 1024 * 1024; // 2 MB
const ALLOWED_BRANDING_MIMES = new Set([
  'image/png',
  'image/webp',
  'image/jpeg',
  'image/svg+xml',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

const ADMIN_ROLES = new Set(['DIRECTOR', 'ACCOUNTANT']);

const generateUuid = () => {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const inferBrandingExt = (file) => {
  const mime = String(file?.type || '').toLowerCase();
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/svg+xml') return 'svg';
  if (mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon') return 'ico';
  const name = String(file?.name || '');
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx + 1).toLowerCase().replace(/[^a-z0-9]/g, '') || 'png' : 'png';
};

const sanitizeCompanyLegalForDb = (legal = {}) => {
  if (!legal || typeof legal !== 'object') return {};
  const copy = { ...legal };
  if (isForbiddenClientBlobOrDataUri(copy.logoDataUrl)) delete copy.logoDataUrl;
  if (isForbiddenClientBlobOrDataUri(copy.faviconDataUrl)) delete copy.faviconDataUrl;
  return copy;
};

export const getBrandingPublicUrl = (storagePath) => {
  if (!storagePath || typeof storagePath !== 'string') return '';
  const clean = storagePath.trim().replace(/^\/+/, '');
  if (!clean || isForbiddenClientBlobOrDataUri(clean)) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  if (!isSupabaseConfigured || !supabase) return '';
  const { data } = supabase.storage.from(BRANDING_STORAGE_BUCKET).getPublicUrl(clean);
  return data?.publicUrl || '';
};

// =============================================================================
// 1. SYSTEM CONFIGS & BRANDING (company-branding BUCKET)
// =============================================================================

export const mapSystemConfigRowToApp = (row) => {
  if (!row) return null;
  const legalRaw = row.company_legal && typeof row.company_legal === 'object' ? row.company_legal : {};
  const extra = row.extra_config && typeof row.extra_config === 'object' ? row.extra_config : {};
  const logoPublicUrl = getBrandingPublicUrl(row.logo_storage_path);
  const faviconPublicUrl = getBrandingPublicUrl(row.favicon_storage_path);

  const companyLegal = {
    ...legalRaw,
    companyName: row.company_name || legalRaw.companyName || '',
    shortName: row.short_name || legalRaw.shortName || '',
    taxCode: row.tax_code || legalRaw.taxCode || '',
    address: row.address || legalRaw.address || '',
    phone: row.phone || legalRaw.phone || '',
    hotline: row.hotline || legalRaw.hotline || '',
    email: row.email || legalRaw.email || '',
    website: row.website || legalRaw.website || '',
    logo_storage_path: row.logo_storage_path || null,
    favicon_storage_path: row.favicon_storage_path || null,
    logoUrl: logoPublicUrl || '',
    faviconUrl: faviconPublicUrl || '',
    logoDataUrl: logoPublicUrl || '',
    faviconDataUrl: faviconPublicUrl || '',
    signatories: {
      ...(legalRaw.signatories || {}),
      director: row.director_name || legalRaw.signatories?.director || '',
      chiefAccountant: row.chief_accountant_name || legalRaw.signatories?.chiefAccountant || '',
      treasurer: row.treasurer_name || legalRaw.signatories?.treasurer || '',
      storekeeper: row.storekeeper_name || legalRaw.signatories?.storekeeper || '',
    },
  };

  return {
    ...extra,
    id: row.id,
    company_id: row.company_id,
    accounting_lock_date: row.accounting_lock_date || null,
    companyLegal,
    fuelLossNormVersions: Array.isArray(row.loss_norm_versions) ? row.loss_norm_versions : [],
    bankingAndCredit: {
      ...(extra.bankingAndCredit || {}),
      bankAccounts: Array.isArray(row.default_bank_accounts) ? row.default_bank_accounts : [],
    },
    extra_config: extra,
    version: row.version || 1,
    updated_at: row.updated_at || null,
  };
};

export const fetchSystemConfig = async (companyId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { data: null, error: null, mode: 'local' };
  }
  try {
    const { data, error } = await supabase
      .from('system_configs')
      .select(
        'id, company_id, accounting_lock_date, company_name, short_name, tax_code, address, phone, hotline, email, website, director_name, chief_accountant_name, treasurer_name, storekeeper_name, default_bank_accounts, logo_storage_path, favicon_storage_path, company_legal, loss_norm_versions, extra_config, version, updated_at'
      )
      .eq('company_id', companyId)
      .maybeSingle();

    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data: data ? mapSystemConfigRowToApp(data) : null, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi tải cấu hình hệ thống', mode: 'supabase' };
  }
};

const PRESERVED_EXTRA_KEYS = [
  'opening_balances',
  'shareholder_equity_logs',
  'bank_reconciled_ids',
  'matched_debt_vouchers',
  'monthly_closing_steps',
  'office_cost_allocation_config',
  'lube_inventory',
  'xml_input_invoices',
  'output_invoices',
  'user_permissions_overrides',
];

export const patchSystemConfigExtraRemote = async ({ companyId, patch = {}, userId = null } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: true, data: patch, error: null, mode: 'local' };
  }
  if (!companyId) {
    return { ok: false, data: null, error: 'Thiếu company_id để lưu dữ liệu lên Supabase.', mode: 'supabase' };
  }
  try {
    const { data: existingRow, error: readErr } = await supabase
      .from('system_configs')
      .select('id, extra_config')
      .eq('company_id', companyId)
      .maybeSingle();

    if (readErr) {
      return { ok: false, data: null, error: readErr.message, mode: 'supabase' };
    }

    const currentExtra =
      existingRow?.extra_config && typeof existingRow.extra_config === 'object'
        ? existingRow.extra_config
        : {};
    const nextExtra = {
      ...currentExtra,
      ...(patch && typeof patch === 'object' ? patch : {}),
    };

    const { data, error } = await supabase
      .from('system_configs')
      .upsert(
        {
          company_id: companyId,
          extra_config: nextExtra,
          updated_by: userId || null,
        },
        { onConflict: 'company_id' }
      )
      .select('id, company_id, extra_config, updated_at')
      .single();

    if (error) {
      return { ok: false, data: null, error: error.message, mode: 'supabase' };
    }
    return { ok: true, data: data?.extra_config || nextExtra, error: null, mode: 'supabase' };
  } catch (err) {
    return { ok: false, data: null, error: err?.message || 'Lỗi ghi dữ liệu vào system_configs', mode: 'supabase' };
  }
};

export const saveSystemConfig = async (companyId, config = {}, userId = null) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: config, error: null, mode: 'local' };
  }
  if (!companyId) return { data: null, error: 'Thiếu company_id.', mode: 'supabase' };

  try {
    const legal = sanitizeCompanyLegalForDb(config.companyLegal || {});
    const logoPath = legal.logo_storage_path ?? config.logo_storage_path ?? null;
    const faviconPath = legal.favicon_storage_path ?? config.favicon_storage_path ?? null;
    if (!isSafeStorageObjectPath(logoPath) || !isSafeStorageObjectPath(faviconPath)) {
      return { data: null, error: 'INVALID_STORAGE_PATH: Đường dẫn logo/favicon không hợp lệ (cấm Base64/blob:).', mode: 'supabase' };
    }

    // Bảo vệ các khóa kế toán bền vững (opening_balances, shareholder_equity_logs...) khỏi bị ghi đè khi lưu Cài đặt
    const { data: existingRow } = await supabase
      .from('system_configs')
      .select('extra_config')
      .eq('company_id', companyId)
      .maybeSingle();
    const dbExtra =
      existingRow?.extra_config && typeof existingRow.extra_config === 'object'
        ? existingRow.extra_config
        : {};
    const preservedFromDb = {};
    PRESERVED_EXTRA_KEYS.forEach((k) => {
      if (dbExtra[k] !== undefined && config.extra_config?.[k] === undefined) {
        preservedFromDb[k] = dbExtra[k];
      }
    });

    const extraConfig = {
      ...preservedFromDb,
      ...(config.extra_config || {}),
      workSchedule: config.workSchedule,
      payrollConfig: config.payrollConfig,
      payrollTax: config.payrollTax,
      payroll_policy: config.extra_config?.payroll_policy || config.payroll_policy || config.payrollPolicy,
      accountingTax: config.accountingTax,
      bankingAndCredit: {
        creditTiers: config.bankingAndCredit?.creditTiers,
      },
      alertRules: config.alertRules,
      mInvoiceConfig: config.mInvoiceConfig,
      legalReferences: config.legalReferences,
      costAllocationMethod: config.costAllocationMethod,
      depotFreightMatrix: config.depotFreightMatrix,
      officeCostAllocationConfig: config.officeCostAllocationConfig ?? preservedFromDb.office_cost_allocation_config,
      monthlyClosingSteps: config.monthlyClosingSteps ?? preservedFromDb.monthly_closing_steps,
    };

    const payload = {
      company_id: companyId,
      company_name: legal.companyName || null,
      short_name: legal.shortName || null,
      tax_code: legal.taxCode || null,
      address: legal.address || null,
      phone: legal.phone || null,
      hotline: legal.hotline || null,
      email: legal.email || null,
      website: legal.website || null,
      director_name: legal.signatories?.director || null,
      chief_accountant_name: legal.signatories?.chiefAccountant || null,
      treasurer_name: legal.signatories?.treasurer || null,
      storekeeper_name: legal.signatories?.storekeeper || null,
      default_bank_accounts: Array.isArray(config.bankingAndCredit?.bankAccounts)
        ? config.bankingAndCredit.bankAccounts
        : [],
      logo_storage_path: logoPath || null,
      favicon_storage_path: faviconPath || null,
      company_legal: legal,
      loss_norm_versions: Array.isArray(config.fuelLossNormVersions) ? config.fuelLossNormVersions : [],
      extra_config: extraConfig,
      updated_by: userId || null,
    };

    const { data, error } = await supabase
      .from('system_configs')
      .upsert(payload, { onConflict: 'company_id' })
      .select()
      .single();

    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data: mapSystemConfigRowToApp(data), error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi lưu system_configs', mode: 'supabase' };
  }
};

export const fetchPublicCompanyBranding = async () => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: null, mode: 'local' };
  }
  try {
    const { data, error } = await supabase.rpc('get_public_company_branding');
    if (error) return { data: null, error: error.message, mode: 'supabase' };
    const logoUrl = getBrandingPublicUrl(data?.logo_storage_path);
    const faviconUrl = getBrandingPublicUrl(data?.favicon_storage_path);
    return {
      data: {
        company_name: data?.company_name || 'Petro ERP',
        short_name: data?.short_name || data?.company_name || 'Petro ERP',
        logo_storage_path: data?.logo_storage_path || null,
        favicon_storage_path: data?.favicon_storage_path || null,
        logoUrl,
        faviconUrl,
      },
      error: null,
      mode: 'supabase',
    };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi tải branding công khai', mode: 'supabase' };
  }
};

/**
 * Upload Logo / Favicon lên bucket public-read `company-branding` (<= 2 MB),
 * cập nhật `system_configs` và tự động xóa file cũ (`previousPath`) chống rác Storage.
 */
export const uploadCompanyBrandingAsset = async ({
  file,
  companyId,
  kind = 'logo',
  previousPath = '',
  userId = null,
} = {}) => {
  if (!file) return { ok: false, path: '', publicUrl: '', error: 'Chưa chọn tệp ảnh.' };
  if (file.size > MAX_BRANDING_BYTES) {
    return { ok: false, path: '', publicUrl: '', error: 'Dung lượng tệp vượt quá giới hạn 2 MB.' };
  }
  const mime = String(file.type || '').toLowerCase();
  if (mime && !ALLOWED_BRANDING_MIMES.has(mime)) {
    return { ok: false, path: '', publicUrl: '', error: `Định dạng ${mime} không được hỗ trợ cho Logo/Favicon.` };
  }

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, path: '', publicUrl: '', error: 'Chỉ hỗ trợ upload Storage ở chế độ Supabase.' };
  }
  if (!companyId) return { ok: false, path: '', publicUrl: '', error: 'Thiếu company_id.' };

  const safeKind = kind === 'favicon' ? 'favicon' : 'logo';
  const ext = inferBrandingExt(file);
  const objectPath = `${companyId}/branding/${safeKind}-${generateUuid()}.${ext}`;

  try {
    const { error: uploadErr } = await supabase.storage
      .from(BRANDING_STORAGE_BUCKET)
      .upload(objectPath, file, {
        contentType: mime || `image/${ext === 'jpg' ? 'jpeg' : ext}`,
        cacheControl: '31536000',
        upsert: false,
      });
    if (uploadErr) {
      return { ok: false, path: '', publicUrl: '', error: uploadErr.message };
    }

    const colName = safeKind === 'favicon' ? 'favicon_storage_path' : 'logo_storage_path';
    const { error: dbErr } = await supabase
      .from('system_configs')
      .upsert(
        {
          company_id: companyId,
          [colName]: objectPath,
          updated_by: userId || null,
        },
        { onConflict: 'company_id' }
      );

    if (dbErr) {
      // Rollback file mới vừa tải lên nếu ghi DB thất bại
      await supabase.storage.from(BRANDING_STORAGE_BUCKET).remove([objectPath]).catch(() => {});
      return { ok: false, path: '', publicUrl: '', error: dbErr.message };
    }

    // Dọn file cũ để chống rác Storage
    const cleanPrev = String(previousPath || '').trim().replace(/^\/+/, '');
    if (cleanPrev && cleanPrev !== objectPath && !isForbiddenClientBlobOrDataUri(cleanPrev)) {
      await supabase.storage.from(BRANDING_STORAGE_BUCKET).remove([cleanPrev]).catch(() => {});
    }

    const publicUrl = getBrandingPublicUrl(objectPath);
    return { ok: true, path: objectPath, publicUrl, error: null };
  } catch (err) {
    return { ok: false, path: '', publicUrl: '', error: err?.message || 'Lỗi tải ảnh thương hiệu' };
  }
};

// =============================================================================
// 2. COMPLIANCE DOCS, MAINTENANCE LOGS, TASKS, SUPPLIER DISCOUNTS
// =============================================================================

export const fetchComplianceDocs = async (companyId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) return { data: [], error: null };
  const { data, error } = await supabase
    .from('compliance_docs')
    .select(
      'id, company_id, station_id, doc_type, doc_no, title, issued_by, issued_date, expiry_date, reminder_days, status, attachment_path, note, created_by, updated_by, created_at, updated_at, version'
    )
    .eq('company_id', companyId)
    .neq('status', 'ARCHIVED')
    .order('expiry_date', { ascending: true });
  if (error) return { data: [], error: error.message };
  return {
    data: (data || []).map((d) => ({
      ...d,
      issue_date: d.issued_date,
      issuing_agency: d.issued_by,
      file_url: d.attachment_path || '',
    })),
    error: null,
  };
};

export const upsertComplianceDoc = async ({ companyId, doc = {}, attachmentFile = null, userId = null }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: doc, error: null, mode: 'local' };
  }
  let uploadedPath = null;
  try {
    let attachmentPath = doc.attachment_path ?? doc.file_url ?? null;
    if (attachmentFile) {
      const up = await uploadPrivateAttachment({
        file: attachmentFile,
        companyId,
        stationSegment: doc.station_id || 'VP',
        folder: ATTACHMENT_FOLDERS.COMPLIANCE,
        compressImage: true,
      });
      if (up.error) return { data: null, error: up.error, mode: 'supabase' };
      uploadedPath = up.path;
      attachmentPath = up.path;
    }
    if (!isSafeStorageObjectPath(attachmentPath)) {
      return { data: null, error: 'INVALID_STORAGE_PATH: Cấm Base64/blob: trên hồ sơ pháp lý.', mode: 'supabase' };
    }

    const payload = {
      ...(doc.id && /^[0-9a-f-]{36}$/i.test(String(doc.id)) ? { id: doc.id } : {}),
      company_id: companyId,
      station_id: doc.station_id || null,
      doc_type: doc.doc_type || 'OTHER',
      doc_no: String(doc.doc_no || '').trim() || `HS-${Date.now().toString().slice(-6)}`,
      title: String(doc.title || doc.doc_type || 'Hồ sơ pháp lý').trim(),
      issued_by: doc.issued_by ?? doc.issuing_agency ?? null,
      issued_date: doc.issued_date ?? doc.issue_date ?? null,
      expiry_date: doc.expiry_date,
      reminder_days: Number(doc.reminder_days ?? 30),
      status: doc.status || 'VALID',
      attachment_path: attachmentPath || null,
      note: doc.note || null,
      ...(doc.id ? { updated_by: userId || null } : { created_by: userId || null, updated_by: userId || null }),
    };

    const { data, error } = await supabase
      .from('compliance_docs')
      .upsert(payload, { onConflict: 'id' })
      .select()
      .single();

    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      return { data: null, error: error.message, mode: 'supabase' };
    }
    return {
      data: { ...data, issue_date: data.issued_date, issuing_agency: data.issued_by, file_url: data.attachment_path || '' },
      error: null,
      mode: 'supabase',
    };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    return { data: null, error: err?.message || 'Lỗi lưu hồ sơ pháp lý', mode: 'supabase' };
  }
};

export const archiveComplianceDoc = async (companyId, docId, userId = null) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return { ok: true, error: null };
  const { error } = await supabase
    .from('compliance_docs')
    .update({ status: 'ARCHIVED', updated_by: userId || null })
    .eq('company_id', companyId)
    .eq('id', docId);
  return { ok: !error, error: error?.message || null };
};

export const fetchMaintenanceLogs = async (companyId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) return { data: [], error: null };
  const { data, error } = await supabase
    .from('maintenance_logs')
    .select(
      'id, company_id, station_id, tank_id, pump_nozzle_id, equipment_name, maintenance_type, issue_description, action_taken, vendor_name, technician_name, seal_opened, new_seal_no, cost_amount, performed_date, next_due_date, status, photo_path, request_id, voucher_id, created_by, created_at, version'
    )
    .eq('company_id', companyId)
    .neq('status', 'CANCELLED')
    .order('performed_date', { ascending: false })
    .limit(300);
  if (error) return { data: [], error: error.message };
  return {
    data: (data || []).map((l) => ({ ...l, log_date: l.performed_date })),
    error: null,
  };
};

export const createMaintenanceLogRemote = async ({ companyId, log = {}, photoFile = null, userId = null }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: log, error: null, mode: 'local' };
  }
  let uploadedPath = null;
  try {
    let photoPath = log.photo_path || null;
    if (photoFile) {
      const up = await uploadPrivateAttachment({
        file: photoFile,
        companyId,
        stationSegment: log.station_id || 'VP',
        folder: ATTACHMENT_FOLDERS.MAINTENANCE,
        compressImage: true,
      });
      if (up.error) return { data: null, error: up.error, mode: 'supabase' };
      uploadedPath = up.path;
      photoPath = up.path;
    }
    if (!isSafeStorageObjectPath(photoPath)) {
      return { data: null, error: 'INVALID_STORAGE_PATH: Cấm Base64/blob: trên nhật ký bảo trì.', mode: 'supabase' };
    }

    const payload = {
      company_id: companyId,
      station_id: log.station_id,
      tank_id: log.tank_id || null,
      pump_nozzle_id: log.pump_nozzle_id || null,
      equipment_name: String(log.equipment_name || '').trim(),
      maintenance_type: log.maintenance_type || (log.seal_opened ? 'SEAL_REPLACEMENT' : 'CORRECTIVE'),
      issue_description: String(log.issue_description || '').trim(),
      action_taken: log.action_taken || null,
      vendor_name: log.vendor_name || null,
      technician_name: log.technician_name || null,
      seal_opened: Boolean(log.seal_opened),
      new_seal_no: log.new_seal_no || null,
      cost_amount: Math.max(0, Number(log.cost_amount || 0)),
      performed_date: log.performed_date || log.log_date || getTodayVN(),
      next_due_date: log.next_due_date || null,
      status: log.status || 'COMPLETED',
      photo_path: photoPath || null,
      request_id: log.request_id || null,
      voucher_id: log.voucher_id || null,
      created_by: userId || null,
    };

    const { data, error } = await supabase.from('maintenance_logs').insert([payload]).select().single();
    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      return { data: null, error: error.message, mode: 'supabase' };
    }
    return { data: { ...data, log_date: data.performed_date }, error: null, mode: 'supabase' };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    return { data: null, error: err?.message || 'Lỗi tạo nhật ký bảo trì', mode: 'supabase' };
  }
};

export const cancelMaintenanceLogRemote = async (companyId, logId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return { ok: true, error: null };
  const { error } = await supabase
    .from('maintenance_logs')
    .update({ status: 'CANCELLED' })
    .eq('company_id', companyId)
    .eq('id', logId);
  return { ok: !error, error: error?.message || null };
};

export const fetchTasks = async (companyId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) return { data: [], error: null };
  const { data, error } = await supabase
    .from('tasks')
    .select(
      'id, company_id, station_id, task_code, title, description, priority, assignee_id, assignee_employee_id, assignee_name, assignee_email, due_date, status, report_note, attachment_path, completion_photo_path, completed_at, created_by, created_at, updated_at, version'
    )
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(300);
  if (error) return { data: [], error: error.message };
  return {
    data: (data || []).map((t) => ({
      ...t,
      assigned_to_name: t.assignee_name || '',
      assigned_to_email: t.assignee_email || '',
      evidence_file_name: t.completion_photo_path ? t.completion_photo_path.split('/').pop() : '',
    })),
    error: null,
  };
};

const normalizeTaskStatusForDb = (status) => {
  const s = String(status || 'TODO').toUpperCase();
  if (s === 'COMPLETED') return 'DONE';
  if (['TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED'].includes(s)) return s;
  return 'TODO';
};

const normalizeTaskPriorityForDb = (priority) => {
  const p = String(priority || 'MEDIUM').toUpperCase();
  if (p === 'NORMAL') return 'MEDIUM';
  if (['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(p)) return p;
  return 'MEDIUM';
};

export const createTaskRemote = async ({ companyId, task = {}, attachmentFile = null, userId }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return { data: task, error: null, mode: 'local' };
  let uploadedPath = null;
  try {
    let attachmentPath = task.attachment_path || null;
    if (attachmentFile) {
      const up = await uploadPrivateAttachment({
        file: attachmentFile,
        companyId,
        stationSegment: task.station_id || 'VP',
        folder: ATTACHMENT_FOLDERS.TASKS,
        compressImage: true,
      });
      if (up.error) return { data: null, error: up.error, mode: 'supabase' };
      uploadedPath = up.path;
      attachmentPath = up.path;
    }

    const payload = {
      company_id: companyId,
      station_id: task.station_id || null,
      task_code: task.task_code || `CV-${getTodayVN().replace(/-/g, '').slice(2)}-${Date.now().toString().slice(-4)}`,
      title: String(task.title || '').trim(),
      description: task.description || null,
      priority: normalizeTaskPriorityForDb(task.priority),
      assignee_id: task.assignee_id || null,
      assignee_employee_id: task.assignee_employee_id || null,
      assignee_name: task.assignee_name || task.assigned_to_name || null,
      assignee_email: task.assignee_email || task.assigned_to_email || null,
      due_date: task.due_date || getTodayVN(),
      status: 'TODO',
      attachment_path: attachmentPath || null,
      created_by: userId,
    };

    const { data, error } = await supabase.from('tasks').insert([payload]).select().single();
    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      return { data: null, error: error.message, mode: 'supabase' };
    }
    return {
      data: { ...data, assigned_to_name: data.assignee_name || '', assigned_to_email: data.assignee_email || '' },
      error: null,
      mode: 'supabase',
    };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    return { data: null, error: err?.message || 'Lỗi tạo công việc', mode: 'supabase' };
  }
};

export const updateTaskReportRemote = async ({
  companyId,
  taskId,
  stationId = null,
  status,
  reportNote = '',
  completionPhotoFile = null,
}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return { data: null, error: null, mode: 'local' };
  let uploadedPath = null;
  try {
    const dbStatus = normalizeTaskStatusForDb(status);
    const patch = {
      status: dbStatus,
      ...(reportNote ? { report_note: reportNote } : {}),
      ...(dbStatus === 'DONE' ? { completed_at: new Date().toISOString() } : {}),
    };

    if (completionPhotoFile) {
      const up = await uploadPrivateAttachment({
        file: completionPhotoFile,
        companyId,
        stationSegment: stationId || 'VP',
        folder: ATTACHMENT_FOLDERS.TASKS,
        compressImage: true,
      });
      if (up.error) return { data: null, error: up.error, mode: 'supabase' };
      uploadedPath = up.path;
      patch.completion_photo_path = up.path;
    }

    const { data, error } = await supabase
      .from('tasks')
      .update(patch)
      .eq('company_id', companyId)
      .eq('id', taskId)
      .select()
      .single();

    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      return { data: null, error: error.message, mode: 'supabase' };
    }
    return { data, error: null, mode: 'supabase' };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    return { data: null, error: err?.message || 'Lỗi cập nhật tiến độ công việc', mode: 'supabase' };
  }
};

export const fetchSupplierDiscountLogs = async (companyId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) return { data: [], error: null };
  const { data, error } = await supabase
    .from('supplier_discount_logs')
    .select(
      'id, company_id, log_date, effective_time, supplier_id, supplier_name, depot_name, depot_code, fuel_category_id, item_code, discount_vnd_per_liter, transport_fee_vnd_per_liter, net_discount_vnd_per_liter, payment_term, raw_message, note, created_by, created_at, version'
    )
    .eq('company_id', companyId)
    .order('log_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(300);
  if (error) return { data: [], error: error.message };
  return {
    data: (data || []).map((r) => ({
      ...r,
      quote_date: r.log_date,
      quote_time: r.effective_time || '',
      fuel_type: r.item_code,
      discount_per_liter: Number(r.discount_vnd_per_liter || 0),
      freight_per_liter: Number(r.transport_fee_vnd_per_liter || 0),
      freight_fee: Number(r.transport_fee_vnd_per_liter || 0),
      net_discount: Number(r.net_discount_vnd_per_liter || 0),
      discounts: { [r.item_code]: Number(r.discount_vnd_per_liter || 0) },
    })),
    error: null,
  };
};

export const createSupplierDiscountLogRemote = async ({ companyId, quote = {}, userId = null }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: quote, error: null, mode: 'local' };
  }
  try {
    // Hỗ trợ lưu nhiều mặt hàng trong 1 báo giá (`quote.discounts`) hoặc 1 dòng đơn (`item_code`)
    const discountMap = quote.discounts && typeof quote.discounts === 'object' ? quote.discounts : null;
    const rows = discountMap
      ? Object.entries(discountMap)
          .filter(([, val]) => Number(val) > 0)
          .map(([code, val]) => ({
            company_id: companyId,
            log_date: quote.log_date || quote.quote_date || getTodayVN(),
            effective_time: quote.effective_time || quote.quote_time || null,
            supplier_id: quote.supplier_id || null,
            supplier_name: String(quote.supplier_name || '').trim(),
            depot_name: String(quote.depot_name || 'Kho đầu mối').trim(),
            depot_code: quote.depot_code || null,
            fuel_category_id: quote.fuel_category_id || null,
            item_code: code,
            discount_vnd_per_liter: Number(val || 0),
            transport_fee_vnd_per_liter: Math.max(0, Number(quote.transport_fee_vnd_per_liter ?? quote.freight_fee ?? quote.freight_per_liter ?? 0)),
            payment_term: quote.payment_term || null,
            raw_message: quote.raw_message || null,
            note: quote.note || null,
            created_by: userId || null,
          }))
      : [
          {
            company_id: companyId,
            log_date: quote.log_date || quote.quote_date || getTodayVN(),
            effective_time: quote.effective_time || quote.quote_time || null,
            supplier_id: quote.supplier_id || null,
            supplier_name: String(quote.supplier_name || '').trim(),
            depot_name: String(quote.depot_name || 'Kho đầu mối').trim(),
            depot_code: quote.depot_code || null,
            fuel_category_id: quote.fuel_category_id || null,
            item_code: quote.item_code || quote.fuel_type || 'RON95-E10-M3',
            discount_vnd_per_liter: Number(quote.discount_vnd_per_liter ?? quote.discount_per_liter ?? 0),
            transport_fee_vnd_per_liter: Math.max(0, Number(quote.transport_fee_vnd_per_liter ?? quote.freight_fee ?? quote.freight_per_liter ?? 0)),
            payment_term: quote.payment_term || null,
            raw_message: quote.raw_message || null,
            note: quote.note || null,
            created_by: userId || null,
          },
        ];

    if (rows.length === 0) return { data: [], error: 'Không có mức chiết khấu hợp lệ để lưu.', mode: 'supabase' };

    const { data, error } = await supabase.from('supplier_discount_logs').insert(rows).select();
    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data: data || [], error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi lưu chiết khấu NCC', mode: 'supabase' };
  }
};

// =============================================================================
// 3. ACCOUNTANT VAULT & AUDIT LOGS
// =============================================================================

export const fetchAccountantVault = async (companyId, category = 'CREDENTIALS') => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { data: null, error: null, mode: 'local' };
  }
  try {
    const { data, error } = await supabase
      .from('accountant_vault')
      .select(
        'id, company_id, company_tax_code, version, kdf_iterations, is_initialized, category, title, salt, verifier_iv, verifier_ciphertext, payload_iv, encrypted_payload, item_count, attachment_paths, updated_by, updated_by_id, updated_at'
      )
      .eq('company_id', companyId)
      .eq('category', category)
      .maybeSingle();

    if (error) return { data: null, error: error.message, mode: 'supabase' };
    if (!data) return { data: null, error: null, mode: 'supabase' };

    const vaultVersion = Number(data.version || 2);
    const vaultIterations = Number(data.kdf_iterations || (vaultVersion >= 2 ? 600000 : 250000));
    const vaultCompanyId = data.company_id || companyId || 'DEFAULT';

    return {
      data: {
        id: data.id,
        company_id: vaultCompanyId,
        isInitialized: Boolean(data.is_initialized && data.salt && data.verifier_ciphertext),
        version: vaultVersion,
        kdf: 'PBKDF2-SHA256',
        iterations: vaultIterations,
        salt: data.salt || '',
        verifier:
          data.verifier_iv && data.verifier_ciphertext
            ? {
                v: vaultVersion,
                kdf: 'PBKDF2-SHA256',
                iterations: vaultIterations,
                salt: data.salt || '',
                iv: data.verifier_iv,
                ciphertext: data.verifier_ciphertext,
                ...(vaultVersion >= 2
                  ? { aadMeta: { company_id: vaultCompanyId, record_type: 'VAULT_VERIFIER' } }
                  : {}),
              }
            : null,
        encryptedItems:
          data.payload_iv && data.encrypted_payload
            ? {
                v: vaultVersion,
                kdf: 'PBKDF2-SHA256',
                iterations: vaultIterations,
                salt: data.salt || '',
                iv: data.payload_iv,
                ciphertext: data.encrypted_payload,
                ...(vaultVersion >= 2
                  ? { aadMeta: { company_id: vaultCompanyId, record_type: 'ACCOUNTANT_VAULT' } }
                  : {}),
              }
            : null,
        itemCount: Number(data.item_count || 0),
        attachment_paths: Array.isArray(data.attachment_paths) ? data.attachment_paths : [],
        category: data.category || category,
        title: data.title || 'Két sắt Kế toán',
        updatedAt: data.updated_at || '',
        updatedBy: data.updated_by || '',
      },
      error: null,
      mode: 'supabase',
    };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi tải Két sắt Kế toán', mode: 'supabase' };
  }
};

export const saveAccountantVaultRemote = async ({
  companyId,
  companyTaxCode = '',
  vaultPayload = {},
  userProfile = null,
  category = 'CREDENTIALS',
}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: vaultPayload, error: null, mode: 'local' };
  }
  if (!companyId) return { data: null, error: 'Thiếu company_id.', mode: 'supabase' };

  const safePaths = Array.isArray(vaultPayload.attachment_paths) ? vaultPayload.attachment_paths : [];
  if (safePaths.some((p) => !isSafeStorageObjectPath(p))) {
    return { data: null, error: 'INVALID_STORAGE_PATH: Đường dẫn tệp két sắt không hợp lệ.', mode: 'supabase' };
  }

  try {
    const row = {
      company_id: companyId,
      company_tax_code: companyTaxCode || '0000000000',
      category,
      title: vaultPayload.title || 'Két sắt Kế toán',
      version: Number(vaultPayload.version || 2),
      kdf_iterations: Number(vaultPayload.iterations || 600000),
      is_initialized: Boolean(vaultPayload.isInitialized !== false),
      salt: vaultPayload.salt || '',
      verifier_iv: vaultPayload.verifier?.iv || '',
      verifier_ciphertext: vaultPayload.verifier?.ciphertext || '',
      payload_iv: vaultPayload.encryptedItems?.iv || '',
      encrypted_payload: vaultPayload.encryptedItems?.ciphertext || '',
      item_count: Number(vaultPayload.itemCount || 0),
      attachment_paths: safePaths,
      updated_by: userProfile?.full_name || userProfile?.email || 'Kế toán trưởng',
      updated_by_id: userProfile?.id || null,
    };

    const { data, error } = await supabase
      .from('accountant_vault')
      .upsert(row, { onConflict: 'company_id,category' })
      .select()
      .single();

    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi lưu Két sắt Kế toán', mode: 'supabase' };
  }
};

export const uploadVaultAttachment = async ({ file, companyId }) => {
  // Bắt buộc dùng stationSegment = 'vault' -> path <companyId>/vault/files/<uuid>.<ext> (chặn STATION_MGR & SALES)
  return uploadPrivateAttachment({
    file,
    companyId,
    stationSegment: ATTACHMENT_FOLDERS.VAULT,
    folder: 'files',
    compressImage: true,
  });
};

export const logClientAuditEvent = async (payload = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: true, mode: 'local', error: null };
  }
  try {
    const { data, error } = await supabase.rpc('log_client_audit_event_rpc', {
      p_payload: {
        station_id: payload.station_id || null,
        action: payload.action || payload.action_type || 'CLIENT_EVENT',
        action_name: payload.action_name || payload.action || 'Thao tác hệ thống',
        module: payload.module || 'System',
        module_name: payload.module_name || payload.module || 'Hệ thống',
        table_name: payload.table_name || payload.target_table || payload.module || 'system',
        record_id: payload.record_id ?? payload.target_id ?? '',
        target_name: payload.target_name || '',
        before_data: payload.before_data ?? payload.old_value ?? null,
        after_data: payload.after_data ?? payload.new_value ?? payload.details ?? null,
        status: payload.status || 'SUCCESS',
        note: payload.note || '',
      },
    });
    if (error) return { ok: false, error: error.message, mode: 'supabase' };
    return { ok: true, data, error: null, mode: 'supabase' };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi ghi Audit Log', mode: 'supabase' };
  }
};

export const fetchAuditLogs = async ({ companyId, page = 1, pageSize = 100, filters = {} } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { data: [], totalCount: 0, error: null, mode: 'local' };
  }
  try {
    const safePage = Math.max(1, Number(page) || 1);
    const safeSize = Math.min(200, Math.max(10, Number(pageSize) || 100));
    const from = (safePage - 1) * safeSize;
    const to = from + safeSize - 1;

    let q = supabase
      .from('audit_logs')
      .select(
        'id, company_id, station_id, actor_id, actor_role, actor_name, actor_email, action, action_type, action_name, module, module_name, table_name, record_id, target_id, target_name, before_data, after_data, details, status, note, ip_address, created_at',
        { count: 'exact' }
      )
      .eq('company_id', companyId)
      .order('created_at', { ascending: false })
      .range(from, to);

    if (filters.module && filters.module !== 'ALL') q = q.eq('module', filters.module);
    if (filters.action && filters.action !== 'ALL') q = q.eq('action', filters.action);
    if (filters.dateFrom) q = q.gte('created_at', `${filters.dateFrom}T00:00:00+07:00`);
    if (filters.dateTo) q = q.lte('created_at', `${filters.dateTo}T23:59:59+07:00`);

    const { data, count, error } = await q;
    if (error) return { data: [], totalCount: 0, error: error.message, mode: 'supabase' };

    const mapped = (data || []).map((l) => ({
      ...l,
      timestamp: l.created_at ? new Date(l.created_at).toLocaleString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }) : '',
      action_name: l.action_name || l.action || 'Thao tác hệ thống',
      module: l.module || l.table_name || 'System',
      module_name: l.module_name || l.module || l.table_name || 'Hệ thống',
      target_id: l.target_id || l.record_id || '—',
      target_name: l.target_name || l.record_id || '—',
      old_value: l.before_data ?? null,
      new_value: l.after_data ?? l.details ?? null,
      performed_by_name: l.actor_name || 'Hệ thống',
      performed_by_role: l.actor_role || 'SYSTEM',
      performed_by_email: l.actor_email || '',
    }));

    return { data: mapped, totalCount: count || 0, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: [], totalCount: 0, error: err?.message || 'Lỗi tải Audit Logs', mode: 'supabase' };
  }
};

// =============================================================================
// 4. BUNDLE HYDRATOR + REALTIME GỘP (7 BẢNG ĐỢT 3C, DEBOUNCE 300ms)
// =============================================================================

export const fetchAdminComplianceBundle = async ({
  companyId,
  periodMonth,
  actorRole = '',
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { error: null, mode: 'local' };
  }
  const role = String(actorRole || '').toUpperCase();
  const isAdmin = ADMIN_ROLES.has(role);

  const [
    sysCfgRes,
    empRes,
    compRes,
    maintRes,
    tasksRes,
    payrollRes,
    discRes,
    vaultRes,
    auditRes,
  ] = await Promise.all([
    fetchSystemConfig(companyId),
    fetchEmployeesDirectory({ companyId, includeSensitive: isAdmin, actorRole: role }),
    fetchComplianceDocs(companyId),
    fetchMaintenanceLogs(companyId),
    fetchTasks(companyId),
    isAdmin ? fetchPayrollByMonth({ companyId, periodMonth }) : Promise.resolve({ data: [], error: null }),
    isAdmin ? fetchSupplierDiscountLogs(companyId) : Promise.resolve({ data: [], error: null }),
    isAdmin ? fetchAccountantVault(companyId) : Promise.resolve({ data: null, error: null }),
    isAdmin ? fetchAuditLogs({ companyId, page: 1, pageSize: 150 }) : Promise.resolve({ data: [], error: null }),
  ]);

  const attRes = await fetchAttendanceByMonth({
    companyId,
    periodMonth,
    employees: empRes.data || [],
  });

  return {
    systemConfig: sysCfgRes.data,
    employees: empRes.data || [],
    attendanceMatrix: attRes.matrix,
    payrollRecords: payrollRes.data || [],
    complianceDocs: compRes.data || [],
    maintenanceLogs: maintRes.data || [],
    tasks: tasksRes.data || [],
    supplierDiscountLogs: discRes.data || [],
    accountantVault: vaultRes.data,
    auditLogs: auditRes.data || [],
    error: sysCfgRes.error || empRes.error || null,
    mode: 'supabase',
  };
};

export const subscribeAdminComplianceRealtime = (companyId, onChange, debounceMs = 300) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return () => {};
  }

  let timer = null;
  const dirtyTables = new Set();
  const trigger = (table) => {
    dirtyTables.add(table);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const tables = Array.from(dirtyTables);
      dirtyTables.clear();
      if (typeof onChange === 'function') onChange({ tables });
    }, debounceMs);
  };

  const realtimeTables = [
    'system_configs',
    'attendance_records',
    'payroll_records',
    'compliance_docs',
    'maintenance_logs',
    'tasks',
    'supplier_discount_logs',
  ];

  const channel = supabase.channel(`admin-compliance-${companyId}`);
  realtimeTables.forEach((tbl) => {
    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: tbl, filter: `company_id=eq.${companyId}` },
      () => trigger(tbl)
    );
  });
  channel.subscribe();

  return () => {
    if (timer) clearTimeout(timer);
    supabase.removeChannel(channel);
  };
};

// =============================================================================
// 5. FACTORY ỦY QUYỀN MỎNG CHO DataContext.jsx (0 TDZ)
// =============================================================================

export const createAdminComplianceActions = (getCtx) => {
  const logAuditEvent = ({
    action,
    action_name,
    module,
    module_name,
    target_id,
    target_name,
    old_value,
    new_value,
    details,
    note,
    station_id,
    user,
  } = {}) => {
    const { userProfile, setAuditLogs } = getCtx();
    const activeUser = user || userProfile || {};
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const timeFormatted = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(
      now.getHours()
    )}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    const newLog = {
      id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: timeFormatted,
      action: action || 'AUDIT_ACTION',
      action_name: action_name || action || 'Thao tác hệ thống',
      module: module || 'System',
      module_name: module_name || module || 'Hệ thống',
      target_id: String(target_id || '—'),
      target_name: String(target_name || '—'),
      old_value: old_value !== undefined ? old_value : null,
      new_value: new_value !== undefined ? new_value : (details !== undefined ? details : null),
      performed_by_name: activeUser.full_name || 'Hệ thống / Kế toán',
      performed_by_role: activeUser.role_code || 'ACCOUNTANT',
      performed_by_email: activeUser.email || '',
      ip_address: null,
      note: note || '',
      created_at: now.toISOString(),
    };

    if (isSupabaseMode()) {
      // Ghi thật qua RPC log_client_audit_event_rpc (không chặn luồng đồng bộ UI)
      logClientAuditEvent({
        station_id: station_id || activeUser.station_id || null,
        action: newLog.action,
        action_name: newLog.action_name,
        module: newLog.module,
        module_name: newLog.module_name,
        target_id: newLog.target_id,
        target_name: newLog.target_name,
        before_data: newLog.old_value,
        after_data: newLog.new_value,
        note: newLog.note,
      }).catch(() => {});
    }

    setAuditLogs((prev) => [newLog, ...(Array.isArray(prev) ? prev : [])].slice(0, 500));
    return newLog;
  };

  const updateSystemConfig = async (section, payload, updaterUser = null) => {
    const { userProfile, systemConfig, setSystemConfig, INITIAL_SYSTEM_CONFIG } = getCtx();
    const prevCfg = systemConfig || (isSupabaseMode() ? {} : INITIAL_SYSTEM_CONFIG);
    const updated = section
      ? {
          ...prevCfg,
          [section]:
            typeof payload === 'object' &&
            !Array.isArray(payload) &&
            prevCfg[section] &&
            typeof prevCfg[section] === 'object' &&
            !Array.isArray(prevCfg[section])
              ? { ...prevCfg[section], ...payload }
              : payload,
        }
      : { ...prevCfg, ...payload };

    setSystemConfig(updated);

    const activeUser = updaterUser || userProfile;
    if (isSupabaseMode() && activeUser?.company_id) {
      const res = await saveSystemConfig(activeUser.company_id, updated, activeUser.id);
      if (!res.error && res.data) {
        setSystemConfig(res.data);
      }
    }

    logAuditEvent({
      action: 'UPDATE_SYSTEM_CONFIG',
      action_name: `Cập nhật Cấu hình Hệ thống: ${section || 'Tổng thể'}`,
      module: 'Settings',
      module_name: 'Cài đặt & Cấu hình Hệ thống',
      target_id: section || 'ALL',
      details: `Cập nhật cấu hình phân hệ [${section || 'Toàn bộ'}]`,
      user: activeUser,
    });
    return updated;
  };

  const addComplianceDoc = async (docData, attachmentFile = null) => {
    const { userProfile, setComplianceDocs } = getCtx();
    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await upsertComplianceDoc({
        companyId: userProfile.company_id,
        doc: docData,
        attachmentFile,
        userId: userProfile.id,
      });
      if (res.error) return { error: res.error };
      setComplianceDocs((prev) => [res.data, ...(prev || [])]);
      return res.data;
    }
    const newDoc = { ...docData, id: Date.now(), created_at: new Date().toISOString() };
    setComplianceDocs((prev) => [newDoc, ...(prev || [])]);
    return newDoc;
  };

  const updateComplianceDoc = async (docId, updatedData, attachmentFile = null) => {
    const { userProfile, setComplianceDocs } = getCtx();
    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await upsertComplianceDoc({
        companyId: userProfile.company_id,
        doc: { ...updatedData, id: docId },
        attachmentFile,
        userId: userProfile.id,
      });
      if (res.error) return { error: res.error };
      setComplianceDocs((prev) => (prev || []).map((d) => (String(d.id) === String(docId) ? res.data : d)));
      return res.data;
    }
    setComplianceDocs((prev) =>
      (prev || []).map((d) => (String(d.id) === String(docId) ? { ...d, ...updatedData, updated_at: new Date().toISOString() } : d))
    );
    return { id: docId, ...updatedData };
  };

  const deleteComplianceDoc = async (docId) => {
    const { userProfile, setComplianceDocs } = getCtx();
    if (isSupabaseMode() && userProfile?.company_id) {
      await archiveComplianceDoc(userProfile.company_id, docId, userProfile.id);
    }
    setComplianceDocs((prev) => (prev || []).filter((d) => String(d.id) !== String(docId)));
  };

  const addMaintenanceLog = async (logData, photoFile = null) => {
    const { userProfile, setMaintenanceLogs } = getCtx();
    let savedLog = null;
    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await createMaintenanceLogRemote({
        companyId: userProfile.company_id,
        log: logData,
        photoFile,
        userId: userProfile.id,
      });
      if (res.error) return { error: res.error };
      savedLog = res.data;
      setMaintenanceLogs((prev) => [savedLog, ...(prev || [])]);
    } else {
      savedLog = { ...logData, id: Date.now(), created_at: new Date().toISOString() };
      setMaintenanceLogs((prev) => [savedLog, ...(prev || [])]);
    }

    if (savedLog?.seal_opened) {
      logAuditEvent({
        station_id: savedLog.station_id || null,
        action: 'PUMP_SEAL_MAINTENANCE_ALERT',
        action_name: `Báo cáo mở kẹp chì trụ bơm (${savedLog.station_code || 'TRẠM'})`,
        module: 'COMPLIANCE_MAINTENANCE',
        module_name: 'Pháp lý & Kiểm định',
        target_id: savedLog.id || savedLog.station_code || 'TRAM',
        target_name: savedLog.equipment_name || 'Trụ bơm',
        note: `Sự cố: ${savedLog.issue_description || ''} • Kẹp chì mới: ${savedLog.new_seal_no || 'Đo lường bấm niêm phong'} • KTV: ${savedLog.technician_name || ''}`,
      });
    }
    return savedLog;
  };

  const deleteMaintenanceLog = async (logId) => {
    const { userProfile, setMaintenanceLogs } = getCtx();
    if (isSupabaseMode() && userProfile?.company_id) {
      await cancelMaintenanceLogRemote(userProfile.company_id, logId);
    }
    setMaintenanceLogs((prev) => (prev || []).filter((l) => String(l.id) !== String(logId)));
  };

  const createTask = async (payload, attachmentFile = null) => {
    const { userProfile, staffList, tasks, setTasks } = getCtx();
    const assignee = (staffList || []).find(
      (s) => String(s.id) === String(payload.assigned_to_id || payload.assignee_id) ||
             (payload.assigned_to_email && s.email === payload.assigned_to_email)
    ) || {};

    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await createTaskRemote({
        companyId: userProfile.company_id,
        task: {
          ...payload,
          station_id: payload.station_id || assignee.station_id || null,
          assignee_id: assignee.user_profile_id || payload.assignee_id || null,
          assignee_employee_id: assignee.id || null,
          assignee_name: assignee.full_name || payload.assigned_to_name || '',
          assignee_email: assignee.email || assignee.work_email || payload.assigned_to_email || '',
        },
        attachmentFile,
        userId: userProfile.id,
      });
      if (res.error) return { error: res.error };
      setTasks((prev) => [res.data, ...(prev || [])]);
      return res.data;
    }

    const newTask = {
      id: Date.now(),
      task_code: `CV-${getTodayVN().replace(/-/g, '').slice(2)}-0${(tasks || []).length + 1}`,
      title: payload.title,
      description: payload.description,
      station_id: assignee.station_id || payload.station_id || null,
      station_name: assignee.station_name || 'Khối Văn Phòng',
      assigned_by_name: userProfile?.full_name,
      assigned_to_name: assignee.full_name || payload.assigned_to_name || '',
      assigned_to_email: assignee.email || payload.assigned_to_email || '',
      priority: payload.priority || 'MEDIUM',
      due_date: payload.due_date || getTodayVN(),
      status: 'TODO',
      report_note: '',
      evidence_file_name: '',
      completed_at: null,
    };
    setTasks((prev) => [newTask, ...(prev || [])]);
    return newTask;
  };

  const updateTaskReport = async (taskId, newStatus, reportNote = '', evidenceFile = null) => {
    const { userProfile, tasks, setTasks } = getCtx();
    if (isSupabaseMode() && userProfile?.company_id) {
      const cur = (tasks || []).find((t) => String(t.id) === String(taskId));
      const res = await updateTaskReportRemote({
        companyId: userProfile.company_id,
        taskId,
        stationId: cur?.station_id || null,
        status: newStatus,
        reportNote,
        completionPhotoFile: evidenceFile,
      });
      if (res.error) return { error: res.error };
      setTasks((prev) =>
        (prev || []).map((t) =>
          String(t.id) === String(taskId)
            ? {
                ...t,
                ...res.data,
                evidence_file_name: res.data?.completion_photo_path
                  ? res.data.completion_photo_path.split('/').pop()
                  : t.evidence_file_name,
              }
            : t
        )
      );
      return res.data;
    }

    const dbStatus = normalizeTaskStatusForDb(newStatus);
    setTasks((prev) =>
      (prev || []).map((t) =>
        String(t.id) === String(taskId)
          ? {
              ...t,
              status: dbStatus,
              report_note: reportNote || t.report_note,
              evidence_file_name: evidenceFile?.name || t.evidence_file_name,
              completed_at: dbStatus === 'DONE' ? new Date().toLocaleString('vi-VN') : t.completed_at,
            }
          : t
      )
    );
    return { id: taskId, status: dbStatus };
  };

  const addSupplierDiscountLog = async (newQuote) => {
    if (!newQuote) return null;
    const { userProfile, setSupplierDiscountLogs, setSupplierQuotes } = getCtx();

    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await createSupplierDiscountLogRemote({
        companyId: userProfile.company_id,
        quote: newQuote,
        userId: userProfile.id,
      });
      if (res.error) return { error: res.error };
      const rows = (res.data || []).map((r) => ({
        ...r,
        quote_date: r.log_date,
        quote_time: r.effective_time || '',
        fuel_type: r.item_code,
        discount_per_liter: Number(r.discount_vnd_per_liter || 0),
        freight_per_liter: Number(r.transport_fee_vnd_per_liter || 0),
        freight_fee: Number(r.transport_fee_vnd_per_liter || 0),
        net_discount: Number(r.net_discount_vnd_per_liter || 0),
        discounts: { [r.item_code]: Number(r.discount_vnd_per_liter || 0) },
      }));
      setSupplierDiscountLogs((prev) => [...rows, ...(Array.isArray(prev) ? prev : [])]);
      setSupplierQuotes((prev) => [...rows, ...(Array.isArray(prev) ? prev : [])]);
      return rows[0] || null;
    }

    const item = {
      ...newQuote,
      id: newQuote.id || Date.now(),
      createdAt: newQuote.createdAt || new Date().toISOString(),
    };
    setSupplierDiscountLogs((prev) => [item, ...(Array.isArray(prev) ? prev : [])]);
    setSupplierQuotes((prev) => [item, ...(Array.isArray(prev) ? prev : [])]);
    return item;
  };

  const saveEncryptedVault = async (nextVault) => {
    const { userProfile, safeSystemConfig, encryptedAccountantVault, setEncryptedAccountantVault, INITIAL_ACCOUNTANT_VAULT } = getCtx();
    const base = encryptedAccountantVault || INITIAL_ACCOUNTANT_VAULT;
    const vaultVersion = Number(nextVault?.version || base?.version || 2);
    const vaultIterations = Number(nextVault?.iterations || base?.iterations || 600000);
    const vaultCompanyId = nextVault?.company_id || userProfile?.company_id || base?.company_id || 'DEFAULT';
    const merged = {
      ...base,
      ...nextVault,
      version: vaultVersion,
      iterations: vaultIterations,
      company_id: vaultCompanyId,
      updatedAt: new Date().toISOString(),
      updatedBy: userProfile?.full_name || 'Kế toán trưởng',
    };

    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await saveAccountantVaultRemote({
        companyId: userProfile.company_id,
        companyTaxCode: safeSystemConfig?.companyLegal?.taxCode || '',
        vaultPayload: merged,
        userProfile,
      });
      if (res?.error) {
        return { error: res.error };
      }
    }
    setEncryptedAccountantVault(merged);
    return { data: merged, error: null };
  };

  const resetAccountantVault = async () => {
    const { userProfile, safeSystemConfig, setEncryptedAccountantVault, INITIAL_ACCOUNTANT_VAULT } = getCtx();
    setEncryptedAccountantVault(INITIAL_ACCOUNTANT_VAULT);
    if (isSupabaseMode() && userProfile?.company_id) {
      await saveAccountantVaultRemote({
        companyId: userProfile.company_id,
        companyTaxCode: safeSystemConfig?.companyLegal?.taxCode || '',
        vaultPayload: {
          ...INITIAL_ACCOUNTANT_VAULT,
          isInitialized: false,
          salt: '',
          verifier: { iv: '', ciphertext: '' },
          encryptedItems: { iv: '', ciphertext: '' },
          itemCount: 0,
        },
        userProfile,
      });
    }
    logAuditEvent({
      action: 'VAULT_RESET',
      action_name: 'Đặt lại Két sắt Tài khoản Kế toán',
      module: 'AccountantVault',
      module_name: 'Két sắt Tài khoản Kế toán',
      target_id: 'CREDENTIALS',
      target_name: 'Két sắt Tài khoản',
    });
  };

  const logVaultAudit = (action, actionName, targetServiceName = '', note = '') => {
    logAuditEvent({
      action: `VAULT_${action}`,
      action_name: actionName || `Két sắt: ${action}`,
      module: 'AccountantVault',
      module_name: 'Két sắt Tài khoản Kế toán',
      target_id: String(targetServiceName || '—'),
      target_name: String(targetServiceName || 'Két sắt Tài khoản'),
      note: note || '',
    });
  };

  const runOfficeCostAllocation = async ({ method = 'LITERS', periodMonth = getTodayVN().slice(0, 7) } = {}) => {
    const {
      allJournalEntries,
      stations,
      tankLogs,
      userProfile,
      refreshAccountingPeriod,
      setManualJournalEntries,
      setOfficeCostAllocationConfig,
    } = getCtx();

    const isSupa = isSupabaseMode();
    let totalOfficeExpense = isSupa ? 0 : 185000000;
    const vpEntries = (allJournalEntries || []).filter(
      (je) =>
        (je.station_code === 'VP' || je.station_code === 'VAN_PHONG' || !je.station_id) &&
        (je.debit_account?.startsWith('642') || je.debit_account?.startsWith('635')) &&
        (je.entry_date || '').startsWith(periodMonth)
    );
    if (vpEntries.length > 0) {
      const entryTotal = vpEntries.reduce((s, e) => s + Number(e.amount || 0), 0);
      if (isSupa || entryTotal > totalOfficeExpense) totalOfficeExpense = entryTotal;
    }

    const stMetrics = (stations || []).map((st) => {
      const stInv = (tankLogs || []).filter(
        (r) => sameStationId(r.station_id, st.id) || (st.station_code && r.station_code === st.station_code)
      );
      const realSoldLiters = stInv.reduce((s, r) => s + Number(r.egas_sold_liters || 0), 0);
      const soldLiters =
        realSoldLiters || (!isSupa ? (sameStationId(st.id, 1) ? 5549.44 : 1446.28) : 0);
      const revenue = soldLiters * 20500;
      return {
        station_id: st.id,
        station_code: st.station_code,
        station_name: st.station_name,
        soldLiters,
        revenue,
      };
    });

    const totalLiters = stMetrics.reduce((s, m) => s + m.soldLiters, 0) || 1;
    const totalRev = stMetrics.reduce((s, m) => s + m.revenue, 0) || 1;

    const allocations = stMetrics.map((m) => {
      const ratio = method === 'LITERS' ? m.soldLiters / totalLiters : m.revenue / totalRev;
      const allocatedAmount = Math.round(totalOfficeExpense * ratio);
      return { ...m, ratio, allocatedAmount };
    });

    const voucherPrefix = `PB-CPVP-${periodMonth.replace('-', '')}`;
    const allocEntries = allocations
      .filter((al) => al.allocatedAmount > 0)
      .map((al, idx) => ({
        id: `je-alloc-${Date.now()}-${idx}`,
        entry_date: getLastDayOfMonth(periodMonth),
        voucher_no: `${voucherPrefix}-${String(idx + 1).padStart(2, '0')}`,
        source_module: 'Phân bổ chi phí VP TT99',
        station_code: al.station_code,
        description: `Phân bổ chi phí văn phòng tháng ${periodMonth} về ${al.station_code} theo ${
          method === 'LITERS'
            ? 'Sản lượng Lít (' + (al.ratio * 100).toFixed(1) + '%)'
            : 'Doanh thu (' + (al.ratio * 100).toFixed(1) + '%)'
        }`,
        debit_account: '642',
        credit_account: '642',
        partner_id: 'VP',
        partner_name: 'Văn phòng Công ty',
        partner_credit_id: al.station_code,
        amount: al.allocatedAmount,
        is_auto: false,
      }));

    const nextAllocConfig = {
      method,
      periodMonth,
      lastRun: new Date().toISOString(),
      totalOfficeExpense,
      allocations,
    };

    if (isSupa && userProfile?.company_id) {
      if (allocEntries.length > 0) {
        const glRes = await postPeriodOrAdjustmentVoucherRemote({
          voucherType: 'NVK',
          voucherDate: getLastDayOfMonth(periodMonth),
          description: `Phân bổ chi phí văn phòng tháng ${periodMonth}`,
          isAuto: true,
          sourceModule: 'Phân bổ chi phí VP TT99',
          idempotencyKey: `${voucherPrefix}:${userProfile.company_id}`,
          stations,
          lines: allocEntries.map((ae) => ({
            debit_account: ae.debit_account,
            credit_account: ae.credit_account,
            amount: ae.amount,
            description: ae.description,
            station_code: ae.station_code,
          })),
        });
        if (glRes?.error) {
          return { success: false, message: `Lỗi ghi bút toán phân bổ chi phí VP: ${glRes.error}` };
        }
      }
      await patchSystemConfigExtraRemote({
        companyId: userProfile.company_id,
        patch: { office_cost_allocation_config: nextAllocConfig },
        userId: userProfile?.id || null,
      });
      if (typeof refreshAccountingPeriod === 'function') {
        await refreshAccountingPeriod({ silent: true });
      }
    } else if (allocEntries.length > 0) {
      setManualJournalEntries((prev) => [
        ...allocEntries,
        ...(prev || []).filter((e) => !(e.voucher_no || '').startsWith(voucherPrefix)),
      ]);
    }

    setOfficeCostAllocationConfig(nextAllocConfig);

    logAuditEvent({
      action: 'ALLOCATE_HQ_COST',
      action_name: 'Phân bổ chi phí văn phòng về từng trạm',
      module: 'GeneralAccounting',
      module_name: 'Kế toán Tổng hợp & P&L',
      target_id: voucherPrefix,
      target_name: `Kỳ ${periodMonth} (${method === 'LITERS' ? 'Theo Lít' : 'Theo Doanh Thu'})`,
      old_value: { status: 'UNALLOCATED' },
      new_value: {
        method,
        totalOfficeExpense,
        allocations: allocations.map((a) => ({
          code: a.station_code,
          ratio: (a.ratio * 100).toFixed(1) + '%',
          amount: a.allocatedAmount,
        })),
      },
      note: `Phân bổ ${totalOfficeExpense.toLocaleString('vi-VN')} ₫ chi phí VP về ${allocations.length} trạm xăng`,
    });

    return { totalOfficeExpense, allocations };
  };

  return {
    logAuditEvent,
    updateSystemConfig,
    uploadCompanyBrandingAsset,
    addComplianceDoc,
    updateComplianceDoc,
    deleteComplianceDoc,
    addMaintenanceLog,
    deleteMaintenanceLog,
    createTask,
    updateTaskReport,
    addSupplierDiscountLog,
    addSupplierQuote: addSupplierDiscountLog,
    saveEncryptedVault,
    resetAccountantVault,
    logVaultAudit,
    runOfficeCostAllocation,
  };
};

/**
 * Chuẩn hóa safeSystemConfig dùng chung cho DataContext:
 * - Supabase mode: KHÔNG bơm tên pháp nhân mẫu, người ký mẫu hay số TK ngân hàng giả (118686868/0071001234567).
 * - Local mode: giữ nguyên tương thích fallback INITIAL_SYSTEM_CONFIG cho 24/24 CI tests.
 */
export const buildSafeSystemConfig = ({
  systemConfig,
  INITIAL_SYSTEM_CONFIG,
  INITIAL_DEPOT_FREIGHT_MATRIX,
  stations = [],
  bccContracts = [],
  pumpNozzles = [],
  tankBaremTables = [],
  fuelCategories = [],
  chartOfAccounts = [],
  accountingLockDate = null,
}) => {
  const isSupa = isSupabaseMode();
  const cfg = systemConfig && typeof systemConfig === 'object' ? systemConfig : {};
  const baseCfg = isSupa ? cfg : { ...INITIAL_SYSTEM_CONFIG, ...cfg };

  const projectedStations = (Array.isArray(stations) ? stations : []).map((st) => {
    const stNozzles = (Array.isArray(pumpNozzles) ? pumpNozzles : []).filter((nz) =>
      sameStationId(nz.station_id, st.id)
    );
    const activeBcc = (Array.isArray(bccContracts) ? bccContracts : []).find(
      (c) => sameStationId(c.station_id, st.id) && c.is_active !== false
    );
    const legacySt = !isSupa
      ? (cfg.stations || INITIAL_SYSTEM_CONFIG.stations || []).find(
          (ls) => sameStationId(ls.id, st.id) || ls.code === (st.station_code || st.code)
        )
      : null;
    return {
      ...st,
      code: st.station_code || st.code,
      station_code: st.station_code || st.code,
      name: st.station_name || st.name,
      station_name: st.station_name || st.name,
      region_zone: normalizeStationRegionZone(st),
      price_zone: normalizeStationRegionZone(st) === 2 ? 'ZONE_2' : 'ZONE_1',
      ownership_type: normalizeOwnershipType(st.ownership_type),
      default_qr_bank_account: st.default_qr_bank_account || '1121.VCB',
      safe_cash_limit: Number(st.safe_cash_limit || 60000000),
      bcc_contract_no: activeBcc?.contract_no ?? st.bcc_contract_no ?? legacySt?.bcc_contract_no ?? '',
      bcc_partner_name: activeBcc?.partner_name ?? st.bcc_partner_name ?? legacySt?.bcc_partner_name ?? '',
      bcc_partner_tax_code: activeBcc?.partner_tax_code ?? st.bcc_partner_tax_code ?? legacySt?.bcc_partner_tax_code ?? '',
      bcc_split_method: activeBcc?.split_method || st.bcc_split_method || legacySt?.bcc_split_method || 'PROFIT_SHARE',
      bcc_company_share_pct: Number(activeBcc?.company_share_pct ?? st.bcc_company_share_pct ?? 100),
      bcc_partner_share_pct: Number(activeBcc?.partner_share_pct ?? st.bcc_partner_share_pct ?? 0),
      bcc_partner_vnd_per_liter: Number(st.bcc_partner_vnd_per_liter ?? legacySt?.bcc_partner_vnd_per_liter ?? 0),
      bcc_accounting_mode: activeBcc?.accounting_mode || st.bcc_accounting_mode || 'POST_TAX_4212',
      bcc_contract: activeBcc || null,
      pumps: stNozzles.length > 0 ? stNozzles : (isSupa ? [] : (legacySt?.pumps || st.pumps || [])),
    };
  });

  const projectedFuelCategories = isSupa
    ? (Array.isArray(fuelCategories) ? fuelCategories : [])
    : (Array.isArray(cfg.fuelCategories) && cfg.fuelCategories.length > 0
        ? cfg.fuelCategories
        : INITIAL_SYSTEM_CONFIG.fuelCategories);

  const emptyLegal = {
    companyName: '',
    shortName: '',
    taxCode: '',
    address: '',
    phone: '',
    hotline: '',
    email: '',
    website: '',
    logo_storage_path: null,
    favicon_storage_path: null,
    logoUrl: '',
    faviconUrl: '',
    logoDataUrl: '',
    faviconDataUrl: '',
    signatories: { director: '', chiefAccountant: '', treasurer: '', storekeeper: '', preparer: '' },
    docPrefixes: { receipt: 'PT-', payment: 'PC-', shift: 'M16-', import: 'NK-', export: 'XK-' },
    eInvoice: { formNo: '1', serial: '', provider: '', autoIssueRetail: false },
  };
  const legalBase = isSupa ? emptyLegal : INITIAL_SYSTEM_CONFIG.companyLegal;
  const payrollPolicy = resolvePayrollPolicy(cfg);

  return {
    ...baseCfg,
    stations: projectedStations,
    costAllocationMethod: baseCfg.costAllocationMethod || INITIAL_SYSTEM_CONFIG.costAllocationMethod,
    fuelLossNorms: (() => {
      const defaultNorms = INITIAL_SYSTEM_CONFIG.fuelLossNorms || [];
      const existingNorms = Array.isArray(baseCfg.fuelLossNorms) && baseCfg.fuelLossNorms.length > 0
        ? baseCfg.fuelLossNorms
        : defaultNorms;
      const hasDo0001 = existingNorms.some((n) => n.fuel_type === 'DO_0001S' || n.fuel_type === 'DO-0001S');
      if (!hasDo0001) {
        const do0001Default = defaultNorms.find((n) => n.fuel_type === 'DO_0001S');
        if (do0001Default) return [...existingNorms, do0001Default];
      }
      return existingNorms;
    })(),
    lossLimits: {
      ...INITIAL_SYSTEM_CONFIG.lossLimits,
      ...(baseCfg.lossLimits || {}),
      DO_0001S: baseCfg.lossLimits?.DO_0001S || INITIAL_SYSTEM_CONFIG.lossLimits.DO_0001S,
      'DO-0001S': baseCfg.lossLimits?.['DO-0001S'] || INITIAL_SYSTEM_CONFIG.lossLimits['DO-0001S'],
    },
    tanks: Array.isArray(tankBaremTables) ? tankBaremTables : [],
    chartOfAccounts: Array.isArray(chartOfAccounts) ? chartOfAccounts : [],
    workSchedule: {
      ...INITIAL_SYSTEM_CONFIG.workSchedule,
      ...(cfg.workSchedule || {}),
      shifts:
        Array.isArray(cfg.workSchedule?.shifts) && cfg.workSchedule.shifts.length > 0
          ? cfg.workSchedule.shifts
          : INITIAL_SYSTEM_CONFIG.workSchedule.shifts,
      otRates: { ...INITIAL_SYSTEM_CONFIG.workSchedule.otRates, ...(cfg.workSchedule?.otRates || {}) },
    },
    payrollPolicy,
    extra_config: {
      ...(cfg.extra_config || {}),
      payroll_policy: payrollPolicy,
    },
    payrollConfig: {
      ...INITIAL_SYSTEM_CONFIG.payrollConfig,
      ...(cfg.payrollConfig || {}),
      baseSalariesByRole: {
        ...INITIAL_SYSTEM_CONFIG.payrollConfig.baseSalariesByRole,
        ...(cfg.payrollConfig?.baseSalariesByRole || {}),
      },
      insuranceRates: {
        ...INITIAL_SYSTEM_CONFIG.payrollConfig.insuranceRates,
        ...(cfg.payrollConfig?.insuranceRates || {}),
        employer_kpcd: payrollPolicy.enable_union_fee ? (payrollPolicy.employer_union_rate * 100) : 0,
      },
      allowances:
        Array.isArray(cfg.payrollConfig?.allowances) && cfg.payrollConfig.allowances.length > 0
          ? cfg.payrollConfig.allowances
          : INITIAL_SYSTEM_CONFIG.payrollConfig.allowances,
      pitDeductionsByYear: {
        ...INITIAL_SYSTEM_CONFIG.payrollConfig.pitDeductionsByYear,
        ...(cfg.payrollConfig?.pitDeductionsByYear || {}),
      },
      pitDeductions: {
        ...INITIAL_SYSTEM_CONFIG.payrollConfig.pitDeductions,
        ...(cfg.payrollConfig?.pitDeductions || {}),
        personal: payrollPolicy.personal_deduction,
        dependent: payrollPolicy.dependent_deduction,
        personalDeduction: payrollPolicy.personal_deduction,
        dependentDeduction: payrollPolicy.dependent_deduction,
      },
    },
    payrollTax: {
      ...INITIAL_SYSTEM_CONFIG.payrollTax,
      ...(cfg.payrollTax || {}),
      personalDeduction: payrollPolicy.personal_deduction || cfg.payrollTax?.personalDeduction || DEFAULT_PAYROLL_POLICY_2026.personal_deduction,
      dependentDeduction: payrollPolicy.dependent_deduction || cfg.payrollTax?.dependentDeduction || DEFAULT_PAYROLL_POLICY_2026.dependent_deduction,
    },
    companyLegal: {
      ...legalBase,
      ...(cfg.companyLegal || {}),
      shortName: cfg.companyLegal?.shortName || legalBase.shortName || '',
      signatories: { ...legalBase.signatories, ...(cfg.companyLegal?.signatories || {}) },
      docPrefixes: { ...legalBase.docPrefixes, ...(cfg.companyLegal?.docPrefixes || {}) },
      eInvoice: { ...legalBase.eInvoice, ...(cfg.companyLegal?.eInvoice || {}) },
    },
    accountingTax: {
      ...INITIAL_SYSTEM_CONFIG.accountingTax,
      ...(cfg.accountingTax || {}),
      lockDate: isSupa
        ? accountingLockDate || null
        : accountingLockDate || cfg.accountingTax?.lockDate || INITIAL_SYSTEM_CONFIG.accountingTax?.lockDate,
      priorYearRevenue: isSupa
        ? (cfg.accountingTax?.priorYearRevenue !== undefined && cfg.accountingTax?.priorYearRevenue !== null
            ? Number(cfg.accountingTax.priorYearRevenue)
            : null)
        : Number(cfg.accountingTax?.priorYearRevenue ?? INITIAL_SYSTEM_CONFIG.accountingTax.priorYearRevenue ?? 65000000000),
      isAffiliateOrExcluded: Boolean(cfg.accountingTax?.isAffiliateOrExcluded ?? false),
      citRate: resolveEffectiveCitRate({
        priorYearRevenue: isSupa
          ? (cfg.accountingTax?.priorYearRevenue ?? null)
          : (cfg.accountingTax?.priorYearRevenue ?? INITIAL_SYSTEM_CONFIG.accountingTax.priorYearRevenue ?? 65000000000),
        isAffiliateOrExcluded: Boolean(cfg.accountingTax?.isAffiliateOrExcluded ?? false),
        customOverrideRate:
          cfg.accountingTax?.priorYearRevenue === undefined || cfg.accountingTax?.priorYearRevenue === null
            ? (cfg.accountingTax?.citRate ?? 20)
            : null,
      }).rate,
      b2b_posting_mode: cfg.accountingTax?.b2b_posting_mode || cfg.accounting?.b2b_posting_mode || 'MINVOICE_PRIMARY',
      kkkntEffectiveDate: cfg.accountingTax?.kkkntEffectiveDate ?? '2026-04-01',
      kkkntEndDate: String(cfg.accountingTax?.kkkntEndDate ?? '').trim(),
      preKkkntVatRate: Number(cfg.accountingTax?.preKkkntVatRate ?? 10),
      postKkkntVatRate:
        cfg.accountingTax?.postKkkntVatRate === 'KKKNT' || cfg.accountingTax?.postKkkntVatRate === 'KKTNT'
          ? 0
          : Number(cfg.accountingTax?.postKkkntVatRate ?? 10),
      envTaxRates: { ...INITIAL_SYSTEM_CONFIG.accountingTax.envTaxRates, ...(cfg.accountingTax?.envTaxRates || {}) },
      exciseTaxRates: { ...INITIAL_SYSTEM_CONFIG.accountingTax.exciseTaxRates, ...(cfg.accountingTax?.exciseTaxRates || {}) },
      egasReconcileConfig: { ...INITIAL_SYSTEM_CONFIG.accountingTax.egasReconcileConfig, ...(cfg.accountingTax?.egasReconcileConfig || {}) },
      roundingAlertConfig: { ...INITIAL_SYSTEM_CONFIG.accountingTax.roundingAlertConfig, ...(cfg.accountingTax?.roundingAlertConfig || {}) },
      shift_rounding_tolerance: Number(cfg.accountingTax?.shift_rounding_tolerance ?? cfg.accounting?.shift_rounding_tolerance ?? 5000),
      monthly_rounding_tolerance: Number(cfg.accountingTax?.monthly_rounding_tolerance ?? cfg.accounting?.monthly_rounding_tolerance ?? 50000),
      priorYearLossCarryforwardByYear: {
        '2026': 0,
        '2027': 0,
        ...(cfg.accountingTax?.priorYearLossCarryforwardByYear || {}),
      },
    },
    fuelLossNormVersions:
      Array.isArray(cfg.fuelLossNormVersions) && cfg.fuelLossNormVersions.length > 0
        ? cfg.fuelLossNormVersions
        : INITIAL_SYSTEM_CONFIG.fuelLossNormVersions,
    legalReferences: { ...DEFAULT_LEGAL_REFERENCES, ...(cfg.legalReferences || {}) },
    bankingAndCredit: {
      ...(isSupa ? { creditTiers: INITIAL_SYSTEM_CONFIG.bankingAndCredit.creditTiers } : INITIAL_SYSTEM_CONFIG.bankingAndCredit),
      ...(cfg.bankingAndCredit || {}),
      bankAccounts: isSupa
        ? (Array.isArray(cfg.bankingAndCredit?.bankAccounts) ? cfg.bankingAndCredit.bankAccounts : [])
        : (Array.isArray(cfg.bankingAndCredit?.bankAccounts) && cfg.bankingAndCredit.bankAccounts.length > 0
            ? cfg.bankingAndCredit.bankAccounts
            : INITIAL_SYSTEM_CONFIG.bankingAndCredit.bankAccounts),
      creditTiers: {
        ...INITIAL_SYSTEM_CONFIG.bankingAndCredit.creditTiers,
        ...(cfg.bankingAndCredit?.creditTiers || {}),
      },
    },
    alertRules: {
      ...INITIAL_SYSTEM_CONFIG.alertRules,
      ...(cfg.alertRules || {}),
      legalAlertDays: { ...INITIAL_SYSTEM_CONFIG.alertRules.legalAlertDays, ...(cfg.alertRules?.legalAlertDays || {}) },
      loanAlertDays: { ...INITIAL_SYSTEM_CONFIG.alertRules.loanAlertDays, ...(cfg.alertRules?.loanAlertDays || {}) },
    },
    mInvoiceConfig: {
      ...(isSupa ? { provider: 'M-INVOICE', connectionMode: 'LIVE', baseUrl: '', taxCode: '', username: '', edgeFunctionName: 'minvoice-sync' } : INITIAL_SYSTEM_CONFIG.mInvoiceConfig),
      ...(cfg.mInvoiceConfig || {}),
      serialMappings: isSupa
        ? (Array.isArray(cfg.mInvoiceConfig?.serialMappings) ? cfg.mInvoiceConfig.serialMappings : [])
        : (Array.isArray(cfg.mInvoiceConfig?.serialMappings) && cfg.mInvoiceConfig.serialMappings.length > 0
            ? cfg.mInvoiceConfig.serialMappings
            : INITIAL_SYSTEM_CONFIG.mInvoiceConfig.serialMappings),
    },
    depotFreightMatrix:
      Array.isArray(cfg.depotFreightMatrix) && cfg.depotFreightMatrix.length > 0
        ? cfg.depotFreightMatrix
        : (INITIAL_SYSTEM_CONFIG.depotFreightMatrix || INITIAL_DEPOT_FREIGHT_MATRIX),
    fuelCategories: projectedFuelCategories,
  };
};
