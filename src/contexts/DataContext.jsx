import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import {
  getSyncMode,
  compressFieldImage,
  uploadFieldEvidenceImage,
  invokeAiMarketProxy,
  fetchSharedMarketSnapshot,
  SYNC_MODES,
} from '../services/supabaseSync';
import {
  DEFAULT_TICKERS,
  GCS_SNAPSHOT_KEY,
} from '../utils/marketIntelNormalizer';
import {
  MARKET_SNAPSHOT_KEY_ALIASES,
  buildDefaultMarketIntelSeedState,
  buildDefaultGcsSeedState,
  fetchMarketSnapshots,
  normalizeRemoteTickerSnapshot,
  normalizeRemoteGcsSnapshot,
  subscribeMarketSnapshotsRealtime,
  persistGcsMarketState,
  fetchLiveMarketIntelAndSync,
} from '../services/marketSnapshotService';
import { normalizeGcsMarketState } from '../utils/fuelTradingEngine';
import { SAMPLE_GCS_BULLETIN_1711 } from '../utils/gcsImageParser';
import { useAuth } from './AuthContext';
import { matchFuelItem } from '../utils/fuelMatcher';
import { applyJournalUpsertBatch } from '../utils/smartImportEngine';
import { safeSetItem, safeGetItem, getLocalStorageUsage, cleanupOldTestImages } from '../utils/safeStorage';
import {
  computeB01BifurcatedBalances,
  computePartnerBalances,
  computeAccountBalance,
  getMonthDateRange,
  validateManualJournalEntry,
} from '../utils/periodBalanceEngine';
import {
  getTodayVN,
  getCurrentMonthVN,
  getNowTimestampVN,
  formatDateVN,
  formatDateTimeVN,
  getVNWeekdayAndHour,
  getCountdownToNextThursday15h,
  getLastDayOfMonth,
} from '../utils/vnDate';
import { checkEntityUsage } from '../utils/deleteGuard';
import {
  DEFAULT_LEGAL_REFERENCES,
  resolveLossNormVersion,
  resolveEffectiveCitRate,
  computeFreight1562Allocation,
  validateStockAndTankNonNegative,
  analyze131KLRoundingRisk,
  normalizeTaxLossCarryforwards,
  applyTaxLossCarryforwardFIFO,
  resolveRetailFuelVatPolicy,
  splitGrossAmountForVat,
} from '../utils/tt99ComplianceEngine';
import {
  computeMonthlyCOGSUnified,
  buildMonthlyCOGSJournalPlan,
  nextCogsAdjustmentVoucherNo,
  normalizeFuelKey,
} from '../utils/cogsEngine';
import {
  findPostedClosingStepFromEntries,
  computeDepreciationPlanForMonth,
  computePrepaidAllocationPlanForMonth,
  postMonthlyClosingStepRemote,
  reverseMonthlyClosingStepRemote,
  postMonthlyCogsRemote,
} from '../services/monthlyClosingService';
import {
  validatePurchaseInvoiceForPosting,
  computePeriodClosingPlan,
} from '../utils/periodClosingEngine';
import {
  checkPeriodLockedStrict,
  validateRequiredMonthKey,
  validateVoucherVaultPayload,
  nextMonotonicVoucherNo,
  validateDeleteManualJournal,
  validateReversalOrAdjustment,
} from '../utils/ledgerGuards';
import { BANK_FACILITIES } from '../constants/bankFacilities';
import { getDataMode, isSupabaseMode, cleanupLegacyPriceLocalCaches } from '../utils/dataMode';
import { upsertVoucherVaultRemote } from '../services/documentArchiveService';
import {
  syncInvoicePaymentStatusRemote,
  markRequestDisbursedRemote,
  markRequestPrintedRemote,
  markShiftBankDepositedRemote,
  updateShiftLogRemote,
  upsertPartnerDbRemote,
  postPeriodOrAdjustmentVoucherRemote,
} from '../services/accountingPersistenceService';
import {
  fetchPriceAdjustments,
  publishPriceAdjustmentRemote,
  acknowledgePriceAdjustmentRemote,
  voidPriceAdjustmentRemote,
  subscribePriceAdjustmentsRealtime,
  resolveEffectiveAndPendingAdjustments,
  buildRetailPriceMap,
  resolveStationRetailPrice,
  getRetailPriceAtFromList,
  buildLocalPriceAdjustmentRecord,
  buildPriceDecisionVoucherSnapshot,
  applyLocalPriceAcknowledge,
  applyLocalPriceVoid,
} from '../services/priceAdjustmentService';
import {
  sameStationId,
  normalizeOwnershipType,
  normalizeStationRegionZone,
  fetchStationInfrastructure,
  subscribeStationInfrastructureRealtime,
  computeTankBookBalanceFromData,
  createStationInfrastructureActions,
  normalizeFuelCategoryToCatalogItem,
  upsertFuelCategoryRemote,
  toggleFuelCategoryStatusRemote,
} from '../services/stationInfrastructureService';
import {
  loadMoreShiftLogs,
} from '../services/shiftService';
import {
  loadMoreTankOperations,
  deriveTankerReceiptsFromDeliveries,
  deriveInternalSupplySummary,
} from '../services/tankOperationsService';
import {
  fetchAllStationOperationsBundle,
  loadMoreStationCashAndRequests,
  subscribeStationOperationsRealtime,
  computeStationSafeCashBalance,
  createStationOperationsActions,
} from '../services/stationCashRequestService';
import {
  subscribeAccountingCoreRealtime,
  saveB2bCustomerWithPartnerRemote,
  deleteOrArchiveB2bCustomerRemote,
  deleteOrArchivePartnerRemote,
  migratePartnerCodesToTaxCodeRemote,
} from '../services/b2bCreditService';
import {
  normalizeTaxCodeDisplay,
  resolveCanonicalPartnerCode,
  isValidTaxCodeForPartnerCode,
} from '../utils/partnerCodeNormalizer';
import {
  subscribeGdtInvoicesRealtime,
} from '../services/gdtInvoiceService';
import {
  fetchAccountingPeriodBundle,
  createAccountingBccActions,
} from '../services/bccSettlementService';
import {
  DEFAULT_PAYROLL_POLICY_2026,
  calculateEmployeePayroll2026,
  calculateStationVolumeBonus,
  createHrPayrollActions,
} from '../services/hrPayrollService';
import {
  fetchAdminComplianceBundle,
  subscribeAdminComplianceRealtime,
  createAdminComplianceActions,
  buildSafeSystemConfig,
  uploadCompanyBrandingAsset,
  fetchAuditLogs,
  uploadVaultAttachment,
  patchSystemConfigExtraRemote,
} from '../services/adminComplianceService';
import {
  postManualVoucherBundleRemote,
  postBankStatementEntriesRemote,
  reverseVoucherRpc,
} from '../services/voucherService';
import {
  validateStaffPayload,
  canWipeOperationalData,
  evaluateRequestAction,
} from '../utils/securityGuards';
import {
  getAllowedStations,
  filterByStationScope,
  getDocStatus,
} from '../utils/appSafetyGuards';
import { numberToVietnameseWords as formatVietnameseMoneyWords } from '../utils/numberToVietnameseWords';
import { computeStationHighWaterMark } from '../utils/stationDomain';
import {
  calculateVietnamPIT2026,
  lookupTankBaremLiters,
  calculateEmployeeAttendanceSummary,
  normalizeVndPrice,
  computeNozzleReading,
  computeShiftMetrics,
  computeTransactionRecord,
  recalculateCustomersWithTransactions,
  checkCreditEligibility,
  enrichTankMetrics,
  cleanTaxCode,
  generateShortPartnerName,
  calculateDocDaysLeft,
  calculateLoanDaysLeft,
  calculateLoanInterest,
  computeComplianceAndDebtAlerts,
} from '../utils/erpHelpers';
import {
  COMPANY_LEGAL_INFO,
  TT99_CHART_OF_ACCOUNTS,
  DEFAULT_TAX_RESOLUTIONS,
} from '../data/tt99ChartOfAccounts';
import {
  DEFAULT_RETAIL_PRICES,
  EMPTY_OPENING_BALANCES,
  INITIAL_VOUCHER_COUNTERS,
  INITIAL_ITEMS_CATALOG,
  INITIAL_TANK_BAREM_TABLES,
  INITIAL_STATIONS,
  SYSTEM_RETAIL_CUSTOMER,
  COMPLIANCE_DOC_TYPES,
  DEFAULT_PLATTS_TABLE,
  INITIAL_DEPOT_FREIGHT_MATRIX,
  INITIAL_SYSTEM_CONFIG,
  INITIAL_ACCOUNTANT_VAULT,
} from '../data/defaultSystemCatalogs';

export {
  getAllowedStations,
  filterByStationScope,
  getDocStatus,
  calculateVietnamPIT2026,
  lookupTankBaremLiters,
  calculateEmployeeAttendanceSummary,
  normalizeVndPrice,
  computeNozzleReading,
  computeShiftMetrics,
  computeTransactionRecord,
  recalculateCustomersWithTransactions,
  checkCreditEligibility,
  enrichTankMetrics,
  cleanTaxCode,
  generateShortPartnerName,
  calculateDocDaysLeft,
  calculateLoanDaysLeft,
  calculateLoanInterest,
  computeComplianceAndDebtAlerts,
  COMPANY_LEGAL_INFO,
  TT99_CHART_OF_ACCOUNTS,
  DEFAULT_TAX_RESOLUTIONS,
  INITIAL_ITEMS_CATALOG,
  INITIAL_STATIONS,
  SYSTEM_RETAIL_CUSTOMER,
  COMPLIANCE_DOC_TYPES,
  DEFAULT_PLATTS_TABLE,
  INITIAL_DEPOT_FREIGHT_MATRIX,
  INITIAL_SYSTEM_CONFIG,
  INITIAL_ACCOUNTANT_VAULT,
};

const DataContext = createContext();

const STORAGE_PREFIX = 'hsp_erp_v29_';
const EMPTY_MARKET_CACHE = {
  status: 'IDLE',
  isLive: false,
  lastUpdated: null,
  tickers: DEFAULT_TICKERS,
  freightMode: 'NORMAL',
  whatIfDeltaP: {},
  forecast: {},
  energyNews: [],
};

export function numberToVietnameseWords(amount) {
  return formatVietnameseMoneyWords(amount, 'đồng chẵn./.');
}

/**
 * State thích ứng chế độ (Single Source of Truth):
 * - Supabase mode: khởi tạo sạch (0 Mock, KHÔNG đọc/ghi localStorage).
 * - Local/Demo mode: đọc/ghi localStorage để giữ tương thích 24/24 CI tests.
 */
function useModeAwareState(key, initialValue) {
  const fullKey = key.startsWith(STORAGE_PREFIX) ? key : `${STORAGE_PREFIX}${key}`;
  const [state, setState] = useState(() => {
    if (isSupabaseMode()) {
      return typeof initialValue === 'function' ? initialValue() : initialValue;
    }
    try {
      const raw = localStorage.getItem(fullKey);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (parsed !== null && parsed !== undefined) return parsed;
      }
    } catch {
      // ignore
    }
    return typeof initialValue === 'function' ? initialValue() : initialValue;
  });

  useEffect(() => {
    if (!isSupabaseMode()) {
      safeSetItem(fullKey, state);
    }
  }, [fullKey, state]);

  return [state, setState];
}

export function DataProvider({ children }) {
  const { userProfile } = useAuth();

  const [devSeeds, setDevSeeds] = useState(null);
  const unseededKeysRef = useRef(null);
  if (unseededKeysRef.current === null && !import.meta.env.PROD && typeof localStorage !== 'undefined') {
    const seedKeys = [
      'hsp_erp_v29_staff', 'hsp_erp_v29_requests', 'hsp_erp_v29_shifts', 'hsp_erp_v29_partners',
      'hsp_erp_v29_customers', 'hsp_erp_v29_credit_txs', 'hsp_erp_v29_tank_logs', 'hsp_erp_v29_tanker_receipts',
      'hsp_erp_v29_internal_cpnb', 'hsp_erp_v29_lube_inv', 'hsp_erp_v29_tasks',
      `${STORAGE_PREFIX}price_updates`, `${STORAGE_PREFIX}priceAdjustments`,
      'hsp_erp_v29_supplier_quotes', 'hsp_erp_v29_price_forecasts',
      'hsp_erp_v29_macro_market', 'hsp_erp_v29_inv_batches', 'hsp_erp_v29_openingBalances',
      'hsp_erp_v29_cashDeposits', 'hsp_erp_v29_voucherVault', 'hsp_erp_v29_advance_settlements',
      'hsp_erp_v29_supplier_payments', 'hsp_erp_v29_xml_invoices', 'hsp_erp_v29_fixed_assets',
      'hsp_erp_v29_ccdc_tools', 'hsp_erp_v29_payroll_records', 'hsp_erp_v29_attendanceMatrices',
      'hsp_erp_v29_output_invoices', 'hsp_erp_v29_shareholder_equity_logs', 'hsp_erp_v29_compliance_docs',
      'hsp_erp_v29_maintenance_logs', 'hsp_erp_v29_bank_loans', 'hsp_erp_v29_audit_logs',
      'hsp_erp_v29_tankDeliveries', 'hsp_erp_v29_dailyReconciliations', 'hsp_erp_v29_salesInvoices',
      'hsp_erp_v29_purchaseInvoices', 'hsp_erp_v29_supplierDiscountLogs', 'hsp_erp_v29_marketIntelCache',
      'hsp_erp_v29_gcsBulletins',
    ];
    unseededKeysRef.current = new Set(seedKeys.filter((k) => localStorage.getItem(k) === null));
  }

  const [stations, setStations] = useState(() =>
    isSupabaseMode() ? [] : safeGetItem('stations', INITIAL_STATIONS)
  );
  const [stationHighWaterMark, setStationHighWaterMark] = useModeAwareState('station_hwm', isSupabaseMode() ? 0 : 4);
  const [bccContracts, setBccContracts] = useState(() =>
    isSupabaseMode() ? [] : safeGetItem('bcc_contracts', [])
  );
  const [tankBaremTables, setTankBaremTables] = useState(() =>
    isSupabaseMode() ? [] : safeGetItem('tank_barem_tables', INITIAL_TANK_BAREM_TABLES)
  );
  const [pumpNozzles, setPumpNozzles] = useState(() =>
    isSupabaseMode() ? [] : safeGetItem('pump_nozzles', [])
  );
  const [fuelCategories, setFuelCategories] = useState(() =>
    isSupabaseMode() ? [] : (INITIAL_SYSTEM_CONFIG.fuelCategories || [])
  );
  const [chartOfAccounts, setChartOfAccounts] = useState([]);
  const [infraHydrated, setInfraHydrated] = useState(() => !isSupabaseMode());

  useEffect(() => {
    if (!isSupabaseMode()) {
      safeSetItem('stations', stations);
      safeSetItem('bcc_contracts', bccContracts);
      safeSetItem('tank_barem_tables', tankBaremTables);
      safeSetItem('pump_nozzles', pumpNozzles);
    }
  }, [stations, bccContracts, tankBaremTables, pumpNozzles]);

  // Local-only safe migration for INITIAL_STATIONS (strictly disabled in Supabase mode)
  useEffect(() => {
    if (isSupabaseMode() || !Array.isArray(stations)) return;
    const existingCodes = new Set(stations.map((s) => s.code || s.station_code));
    const needsUpdate =
      INITIAL_STATIONS.some((initSt) => !existingCodes.has(initSt.station_code)) ||
      stations.some((s) => !s.price_zone || !s.default_qr_bank_account || !s.safe_cash_limit || !s.station_code);
    if (!needsUpdate) return;
    setStations((prev) => {
      const current = Array.isArray(prev) ? prev : [];
      const updated = current.map((s) => {
        const initMatch = INITIAL_STATIONS.find(
          (initSt) => sameStationId(initSt.id, s.id) || initSt.station_code === (s.code || s.station_code)
        );
        return {
          ...s,
          station_id: s.station_id || s.id,
          station_code: s.station_code || s.code || initMatch?.station_code,
          code: s.code || s.station_code || initMatch?.code,
          station_name: s.station_name || s.name || initMatch?.station_name,
          name: s.name || s.station_name || initMatch?.name,
          price_zone: s.price_zone || initMatch?.price_zone || (normalizeStationRegionZone(s) === 2 ? 'ZONE_2' : 'ZONE_1'),
          region_zone: normalizeStationRegionZone(s),
          ownership_type: normalizeOwnershipType(s.ownership_type || initMatch?.ownership_type),
          default_qr_bank_account: s.default_qr_bank_account || initMatch?.default_qr_bank_account || '1121.VCB',
          safe_cash_limit: s.safe_cash_limit || initMatch?.safe_cash_limit || 60000000,
          is_active: s.is_active !== undefined ? s.is_active : true,
        };
      });
      const currCodes = new Set(updated.map((s) => s.code || s.station_code));
      INITIAL_STATIONS.forEach((initSt) => {
        if (!currCodes.has(initSt.station_code)) updated.push(initSt);
      });
      return updated;
    });
  }, [stations]);
  const [staffList, setStaffList] = useModeAwareState('staff', []);
  const [requests, setRequests] = useModeAwareState('requests', []);
  const [shiftLogs, setShiftLogs] = useModeAwareState('shifts', []);
  const [partners, setPartners] = useModeAwareState('partners', []);
  // State: Danh mục Vật tư, Hàng hóa, CCDC & Dịch vụ (TT99/2025/TT-BTC) — khai báo trước refreshStationInfrastructure để tránh TDZ
  const [itemsCatalog, setItemsCatalog] = useModeAwareState(
    'hsp_erp_v29_itemsCatalog',
    isSupabaseMode() ? [] : INITIAL_ITEMS_CATALOG
  );
  const [rawCustomers, setRawCustomers] = useModeAwareState('customers', isSupabaseMode() ? [] : [SYSTEM_RETAIL_CUSTOMER]);
  const [creditTransactions, setCreditTransactions] = useModeAwareState('credit_txs', []);
  const [tankLogs, setTankLogs] = useModeAwareState('tank_logs', []);
  const [localTankerReceipts, setTankerReceipts] = useModeAwareState('tanker_receipts', []);
  const [localInternalSupplyLogs, setInternalSupplyLogs] = useModeAwareState('internal_cpnb', []);
  const [lubeInventory, setLubeInventory] = useModeAwareState('lube_inv', []);
  const [tasks, setTasks] = useModeAwareState('tasks', []);
  const [priceUpdates, setPriceUpdates] = useModeAwareState('price_updates', []);
  const [priceAdjustments, setPriceAdjustments] = useState(() => {
    if (isSupabaseMode()) {
      cleanupLegacyPriceLocalCaches();
      return [];
    }
    return safeGetItem('priceAdjustments', []);
  });
  const [priceAdjustmentsLoading, setPriceAdjustmentsLoading] = useState(false);

  useEffect(() => {
    if (!isSupabaseMode()) {
      safeSetItem('priceAdjustments', priceAdjustments);
    }
  }, [priceAdjustments]);

  const refreshPriceAdjustments = useCallback(async (companyIdOverride = null) => {
    if (!isSupabaseMode()) return [];
    const targetCompanyId = companyIdOverride || userProfile?.company_id || null;
    setPriceAdjustmentsLoading(true);
    try {
      const { data, error } = await fetchPriceAdjustments({ companyId: targetCompanyId, limit: 30 });
      if (!error && Array.isArray(data)) {
        setPriceAdjustments(data);
        return data;
      }
      if (error) console.warn('[DataContext] Lỗi tải kỳ điều hành giá:', error);
    } finally {
      setPriceAdjustmentsLoading(false);
    }
    return [];
  }, [userProfile?.company_id]);

  const refreshStationInfrastructure = useCallback(async (companyIdOverride = null) => {
    if (!isSupabaseMode()) return null;
    const targetCompanyId = companyIdOverride || userProfile?.company_id || null;
    if (!targetCompanyId) return null;
    const res = await fetchStationInfrastructure(targetCompanyId);
    if (!res.error) {
      setStations(res.stations || []);
      setBccContracts(res.bccContracts || []);
      setTankBaremTables(res.tanks || []);
      setPumpNozzles(res.pumpNozzles || []);
      setFuelCategories(res.fuelCategories || []);
      setItemsCatalog((res.fuelCategories || []).map(normalizeFuelCategoryToCatalogItem).filter(Boolean));
      setChartOfAccounts(res.chartOfAccounts || []);
      if (Array.isArray(res.partners)) {
        setPartners(res.partners);
      }
      setInfraHydrated(true);
    } else {
      console.warn('[DataContext] Lỗi tải hạ tầng Trạm/Bồn/Trụ:', res.error);
    }
    return res;
  }, [userProfile?.company_id, setPartners, setItemsCatalog]);

  useEffect(() => {
    if (!isSupabaseMode()) return undefined;
    const companyId = userProfile?.company_id;
    if (!companyId) {
      setStations([]);
      setBccContracts([]);
      setTankBaremTables([]);
      setPumpNozzles([]);
      setFuelCategories([]);
      setChartOfAccounts([]);
      setInfraHydrated(false);
      return undefined;
    }
    refreshStationInfrastructure(companyId);
    return subscribeStationInfrastructureRealtime(companyId, () => {
      refreshStationInfrastructure(companyId);
    });
  }, [userProfile?.company_id, refreshStationInfrastructure]);

  useEffect(() => {
    if (!isSupabaseMode()) return undefined;
    cleanupLegacyPriceLocalCaches();
    const companyId = userProfile?.company_id;
    if (!companyId) {
      setPriceAdjustments([]);
      return undefined;
    }
    refreshPriceAdjustments(companyId);
    return subscribePriceAdjustmentsRealtime(companyId, () => {
      refreshPriceAdjustments(companyId);
    });
  }, [userProfile?.company_id, refreshPriceAdjustments]);
  const [supplierQuotes, setSupplierQuotes] = useModeAwareState('supplier_quotes', []);
  const [priceForecasts, setPriceForecasts] = useModeAwareState('price_forecasts', {});
  const [macroMarketData, setMacroMarketData] = useModeAwareState('macro_market', {});
  const [inventoryBatches, setInventoryBatches] = useModeAwareState('inv_batches', []);

  // State: Két sắt Tài khoản Kế toán (Mã hóa AES-GCM 256-bit, Zero-Knowledge)
  const [encryptedAccountantVault, setEncryptedAccountantVault] = useModeAwareState(
    'accountantVault',
    INITIAL_ACCOUNTANT_VAULT
  );

  const [rawOpeningBalances, setRawOpeningBalances] = useModeAwareState('openingBalances', () => {
    if (isSupabaseMode()) return EMPTY_OPENING_BALANCES;
    try {
      const legacy = localStorage.getItem('hsp_erp_v29_opening_balances');
      if (legacy) {
        const parsed = JSON.parse(legacy);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return {
            fiscalYear: 2026,
            accounts: parsed,
            inventory: [],
            partners: [],
          };
        }
      }
    } catch (e) {
      // ignore
    }
    return EMPTY_OPENING_BALANCES;
  });

  // Normalizer cho openingBalances: hỗ trợ cả schema đối tượng mới { fiscalYear, accounts, inventory, partners } lẫn mảng cũ
  const openingBalances = useMemo(() => {
    let rawAccounts = [];
    const defaultOpening = devSeeds?.INITIAL_OPENING_BALANCES || EMPTY_OPENING_BALANCES;
    let inventory = defaultOpening.inventory;
    let partners = defaultOpening.partners;
    let fiscalYear = 2026;

    if (Array.isArray(rawOpeningBalances)) {
      rawAccounts = rawOpeningBalances;
    } else if (rawOpeningBalances && typeof rawOpeningBalances === 'object') {
      rawAccounts = Array.isArray(rawOpeningBalances.accounts) ? rawOpeningBalances.accounts : defaultOpening.accounts;
      const rawInv = Array.isArray(rawOpeningBalances.inventory) ? [...rawOpeningBalances.inventory] : defaultOpening.inventory;
      if (!rawInv.some((it) => it.item_code === 'DO_0001S' || it.item_code === 'DO-0001S')) {
        const do0001Inv = defaultOpening.inventory.find((i) => i.item_code === 'DO_0001S');
        if (do0001Inv) rawInv.push(do0001Inv);
      }
      inventory = rawInv;
      partners = Array.isArray(rawOpeningBalances.partners) ? rawOpeningBalances.partners : defaultOpening.partners;
      fiscalYear = rawOpeningBalances.fiscalYear || 2026;
    } else {
      rawAccounts = defaultOpening.accounts;
    }

    const accounts = rawAccounts.map((a) => {
      const code = a.account_code || a.accountCode || '';
      const name = a.account_name || a.accountName || '';
      const dr = Number(a.opening_debit ?? a.debitOpening ?? 0);
      const cr = Number(a.opening_credit ?? a.creditOpening ?? 0);
      return {
        ...a,
        account_code: code,
        account_name: name,
        opening_debit: dr,
        opening_credit: cr,
        // Legacy props để hoàn toàn tương thích
        accountCode: code,
        accountName: name,
        debitOpening: dr,
        creditOpening: cr,
      };
    });

    // Tạo mảng lai (Hybrid Array-Object): vừa là Array accounts để map/filter/reduce không bị lỗi,
    // vừa có các thuộc tính .fiscalYear, .accounts, .inventory, .partners
    const hybrid = [...accounts];
    hybrid.fiscalYear = fiscalYear;
    hybrid.accounts = accounts;
    hybrid.inventory = inventory;
    hybrid.partners = partners;
    return hybrid;
  }, [rawOpeningBalances, devSeeds]);

  const setOpeningBalances = useCallback((updater) => {
    setRawOpeningBalances((prev) => {
      const nextVal = typeof updater === 'function' ? updater(prev) : updater;
      return nextVal;
    });
  }, [setRawOpeningBalances]);

  // State Kho lưu trữ chứng từ & Kế toán Đợt 3B (Supabase mode: 0 Mock, 0 localStorage.setItem; Local mode giữ fallback)
  const [cashDeposits, setCashDeposits] = useModeAwareState('cashDeposits', []);
  const [cashCountLogs, setCashCountLogs] = useModeAwareState('cash_count_logs', []);
  const [stationSafeCashSummary, setStationSafeCashSummary] = useState([]);
  const [opsHydrated, setOpsHydrated] = useState(() => !isSupabaseMode());
  const [selectedAccountingMonth, setSelectedAccountingMonth] = useState(() => getCurrentMonthVN());
  const [accountingHydrated, setAccountingHydrated] = useState(() => !isSupabaseMode());
  const [voucherVault, setVoucherVault] = useModeAwareState('voucherVault', []);
  const [manualJournalEntries, setManualJournalEntries] = useModeAwareState('manual_journals', []);
  const [advanceSettlements, setAdvanceSettlements] = useModeAwareState('advance_settlements', []);
  const [supplierPayments, setSupplierPayments] = useModeAwareState('supplier_payments', []);
  const [accountingLockDate, setAccountingLockDate] = useModeAwareState('accounting_lock_date', isSupabaseMode() ? null : '2026-10-31');

  const [xmlInputInvoices, setXmlInputInvoices] = useModeAwareState('xml_invoices', []);
  const [matchedDebtVouchers, setMatchedDebtVouchers] = useModeAwareState('matched_debt_vouchers', isSupabaseMode() ? [] : [101]);
  const [bankReconciledIds, setBankReconciledIds] = useModeAwareState('bank_reconciled_ids', []);

  const [fixedAssets, setFixedAssets] = useModeAwareState('fixed_assets', []);
  const [prepaidTools, setPrepaidTools] = useModeAwareState('ccdc_tools', []);
  const [b09Notes, setB09Notes] = useModeAwareState('b09_notes', []);
  const [bccSettlements, setBccSettlements] = useModeAwareState('bcc_settlements', []);
  const [gdtInvoices, setGdtInvoices] = useModeAwareState('gdt_invoices', []);
  const ccdcTools = prepaidTools;
  const setCcdcTools = setPrepaidTools;
  const [payrollRecords, setPayrollRecords] = useModeAwareState('payroll_records', []);
  const [attendanceMatrices, setAttendanceMatrices] = useModeAwareState('hsp_erp_v29_attendanceMatrices', {});
  const [outputInvoices, setOutputInvoices] = useModeAwareState('output_invoices', []);

  // State Bước 29: Bộ đếm số phiếu tăng dần tự động & Kho lưu chứng từ đã chốt
  const [voucherCounters, setVoucherCounters] = useModeAwareState('voucher_counters', isSupabaseMode() ? {} : INITIAL_VOUCHER_COUNTERS);
  const [voucherHighWaterMark, setVoucherHighWaterMark] = useModeAwareState('voucher_hwm', {});
  const [issuedVouchers, setIssuedVouchers] = useModeAwareState('issued_vouchers', []);

  // State Bước 30: Sổ theo dõi Vốn góp & Chuyển nhượng Cổ phần / Cổ đông (prefix hsp_erp_v29_)
  const [shareholderEquityLogs, setShareholderEquityLogs] = useModeAwareState(
    'shareholder_equity_logs',
    []
  );

  // State Bước 31: Hồ sơ Pháp lý & Kiểm định + Nhật ký Bảo trì & Kẹp chì Trụ bơm (prefix hsp_erp_v29_)
  const [complianceDocs, setComplianceDocs] = useModeAwareState(
    'hsp_erp_v29_compliance_docs',
    []
  );
  const [maintenanceLogs, setMaintenanceLogs] = useModeAwareState(
    'hsp_erp_v29_maintenance_logs',
    []
  );
  // State Phân hệ Tài chính: Quản lý Hạn mức Vay & Khế ước Nhận nợ (Supabase mode: bank_loans)
  const [bankLoans, setBankLoans] = useModeAwareState('hsp_erp_v29_bank_loans', []);
  // State Bước 33: Nhật ký kiểm toán & truy vết hệ thống (Audit Logs)
  const [auditLogs, setAuditLogs] = useModeAwareState(
    'hsp_erp_v29_audit_logs',
    []
  );
  // State Bước 33: Cấu hình Phân bổ Chi phí Văn phòng về từng Trạm
  const [officeCostAllocationConfig, setOfficeCostAllocationConfig] = useModeAwareState(
    'hsp_erp_v29_office_alloc_cfg',
    {
      method: 'LITERS', // 'LITERS' | 'REVENUE'
      periodMonth: getCurrentMonthVN(),
      lastRun: null,
      allocations: [],
    }
  );

  // State: Quản lý Phiếu nhập bồn (Supabase mode: 0 Mock, đọc từ public.tank_deliveries)
  const [tankDeliveries, setTankDeliveries] = useModeAwareState('tankDeliveries', []);

  // Dẫn xuất tự động ở Supabase mode (nhóm theo receipt_group_id & tính động CPNB); Local mode giữ fallback
  const tankerReceipts = useMemo(
    () => (isSupabaseMode() ? deriveTankerReceiptsFromDeliveries(tankDeliveries, stations) : localTankerReceipts),
    [tankDeliveries, stations, localTankerReceipts]
  );
  const internalSupplyLogs = useMemo(
    () => (isSupabaseMode() ? deriveInternalSupplySummary(tankDeliveries, shiftLogs, stations) : localInternalSupplyLogs),
    [tankDeliveries, shiftLogs, stations, localInternalSupplyLogs]
  );

  // State: Đối chiếu 3 chiều EGAS - M16 - HĐĐT, Hóa đơn Bán ra & Hóa đơn Mua vào (Supabase mode: 0 Mock)
  const [dailyReconciliations, setDailyReconciliations] = useModeAwareState('dailyReconciliations', []);
  const [salesInvoices, setSalesInvoices] = useModeAwareState('salesInvoices', []);
  const [purchaseInvoices, setPurchaseInvoices] = useModeAwareState('purchaseInvoices', []);

  // Factory ủy quyền mỏng toàn bộ nghiệp vụ Kế toán / B2B / BCC / TSCĐ / Vay NH / Khóa kỳ (0 TDZ)
  const accountingBccCtxRef = useRef({});
  const {
    updateAccountingLockDate,
    addBankLoan,
    updateBankLoan,
    deleteBankLoan,
    settleBankLoan,
    addFixedAsset,
    updateFixedAsset,
    disposeFixedAsset,
    transferAssetStation,
    addPrepaidTool,
    updatePrepaidTool,
    disposePrepaidTool,
    runMonthlyDepreciationAndAllocation,
    saveDailyReconciliation,
    postDailyReconciliation,
    unlockDailyReconciliation,
    addPurchaseInvoice,
    updatePurchaseInvoice,
    deletePurchaseInvoice,
    postPurchaseInvoiceToLedger,
    unlockPurchaseInvoice,
    saveSalesInvoices,
    postSalesInvoicesToLedger,
    runPeriodClosing,
    calculateBCCStationSettlement,
    postBCCStationSettlement,
    payoutBCCPartner,
    recordCreditTransaction,
    toggleCustomerLock,
    saveB09Notes,
    postOperationalDocToLedger,
  } = useMemo(() => createAccountingBccActions(() => accountingBccCtxRef.current), []);
  const addCcdcTool = addPrepaidTool;

  // Factory ủy quyền mỏng Đợt 3C: Nhân sự / Chấm công / Lương 2026 + Cấu hình / Pháp lý / Bảo trì / Giao việc / Két sắt / Audit (0 TDZ)
  const hrPayrollCtxRef = useRef({});
  const {
    addStaffMember,
    updateStaffMember,
    toggleStaffActive,
    resetStaffPassword,
    updatePayrollEmployee,
    savePayrollBatch,
    updateAttendanceCell,
    batchUpdateAttendance,
    lockAttendanceMonth,
    unlockAttendanceMonth,
    runPayrollAccountingAndPayment,
    loadSamplePayrollPack,
  } = useMemo(() => createHrPayrollActions(() => hrPayrollCtxRef.current), []);

  const adminComplianceCtxRef = useRef({});
  const {
    logAuditEvent,
    updateSystemConfig,
    addComplianceDoc,
    updateComplianceDoc,
    deleteComplianceDoc,
    addMaintenanceLog,
    deleteMaintenanceLog,
    createTask,
    updateTaskReport,
    addSupplierDiscountLog,
    addSupplierQuote,
    saveEncryptedVault,
    resetAccountantVault,
    logVaultAudit,
    runOfficeCostAllocation,
  } = useMemo(() => createAdminComplianceActions(() => adminComplianceCtxRef.current), []);

  // State: Lưu tiến trình 4 bước chốt sổ định kỳ hàng tháng (hsp_erp_v29_monthlyClosingSteps)
  const [monthlyClosingSteps, setMonthlyClosingSteps] = useModeAwareState(
    'monthlyClosingSteps',
    {}
  );

  // State: Cấu hình Hệ thống Trung tâm (Supabase mode: 0 Mock, đọc từ public.system_configs)
  const [systemConfig, setSystemConfig] = useModeAwareState(
    'systemConfig',
    isSupabaseMode() ? {} : INITIAL_SYSTEM_CONFIG
  );

  // State: Báo giá Chiết khấu Nhà cung cấp Real-time (Supabase mode: public.supplier_discount_logs)
  const [supplierDiscountLogs, setSupplierDiscountLogs] = useModeAwareState(
    'supplierDiscountLogs',
    []
  );
  const [adminComplianceHydrated, setAdminComplianceHydrated] = useState(() => !isSupabaseMode());

  // State: Thị trường Thế giới & Dự báo Điều hành (Supabase mode: in-memory 100% từ market_snapshots; Local mode: safeStorage)
  const [marketIntelCache, setMarketIntelCache] = useState(() => {
    if (isSupabaseMode()) {
      cleanupLegacyPriceLocalCaches();
      return buildDefaultMarketIntelSeedState();
    }
    return safeGetItem('marketIntelCache', EMPTY_MARKET_CACHE);
  });
  const marketIntelCacheRef = useRef(marketIntelCache);
  marketIntelCacheRef.current = marketIntelCache;

  useEffect(() => {
    if (!isSupabaseMode()) {
      safeSetItem('marketIntelCache', marketIntelCache);
    }
  }, [marketIntelCache]);

  // Nạp fixture mẫu chỉ ở Local/Dev (!import.meta.env.PROD), giữ Production bundle sạch dữ liệu giả
  useEffect(() => {
    if (import.meta.env.PROD || isSupabaseMode()) return;
    let active = true;
    import('../data/localSeedFixtures').then((seed) => {
      if (!active) return;
      setDevSeeds(seed);
      const unseeded = unseededKeysRef.current;
      if (!unseeded || unseeded.size === 0) return;
      if (unseeded.has('hsp_erp_v29_staff')) setStaffList(seed.INITIAL_STAFF);
      if (unseeded.has('hsp_erp_v29_requests')) setRequests(seed.INITIAL_REQUESTS);
      if (unseeded.has('hsp_erp_v29_shifts')) setShiftLogs(seed.INITIAL_SHIFTS);
      if (unseeded.has('hsp_erp_v29_partners')) setPartners(seed.INITIAL_PARTNERS);
      if (unseeded.has('hsp_erp_v29_customers')) setRawCustomers(seed.RAW_INITIAL_CREDIT_CUSTOMERS);
      if (unseeded.has('hsp_erp_v29_credit_txs')) setCreditTransactions(seed.INITIAL_CREDIT_TRANSACTIONS);
      if (unseeded.has('hsp_erp_v29_tank_logs')) setTankLogs(seed.INITIAL_TANK_LOGS);
      if (unseeded.has('hsp_erp_v29_tanker_receipts')) setTankerReceipts(seed.INITIAL_TANKER_RECEIPTS);
      if (unseeded.has('hsp_erp_v29_internal_cpnb')) setInternalSupplyLogs(seed.INITIAL_INTERNAL_SUPPLY_LOGS);
      if (unseeded.has('hsp_erp_v29_lube_inv')) setLubeInventory(seed.INITIAL_LUBE_INVENTORY);
      if (unseeded.has('hsp_erp_v29_tasks')) setTasks(seed.INITIAL_TASKS);
      if (unseeded.has(`${STORAGE_PREFIX}price_updates`)) setPriceUpdates(seed.INITIAL_PRICE_UPDATES);
      if (unseeded.has(`${STORAGE_PREFIX}priceAdjustments`)) setPriceAdjustments(seed.INITIAL_PRICE_ADJUSTMENTS);
      if (unseeded.has('hsp_erp_v29_supplier_quotes')) setSupplierQuotes(seed.INITIAL_SUPPLIER_QUOTES);
      if (unseeded.has('hsp_erp_v29_price_forecasts')) setPriceForecasts(seed.INITIAL_PRICE_FORECASTS);
      if (unseeded.has('hsp_erp_v29_macro_market')) setMacroMarketData(seed.INITIAL_MACRO_MARKET);
      if (unseeded.has('hsp_erp_v29_inv_batches')) setInventoryBatches(seed.INITIAL_INVENTORY_BATCHES);
      if (unseeded.has('hsp_erp_v29_openingBalances') && localStorage.getItem('hsp_erp_v29_opening_balances') === null) {
        setRawOpeningBalances(seed.INITIAL_OPENING_BALANCES);
      }
      if (unseeded.has('hsp_erp_v29_cashDeposits')) setCashDeposits(seed.INITIAL_CASH_DEPOSITS);
      if (unseeded.has('hsp_erp_v29_voucherVault')) setVoucherVault(seed.INITIAL_VOUCHER_VAULT);
      if (unseeded.has('hsp_erp_v29_advance_settlements')) setAdvanceSettlements(seed.INITIAL_ADVANCE_SETTLEMENTS);
      if (unseeded.has('hsp_erp_v29_supplier_payments')) setSupplierPayments(seed.INITIAL_SUPPLIER_PAYMENTS);
      if (unseeded.has('hsp_erp_v29_xml_invoices')) setXmlInputInvoices(seed.INITIAL_XML_INVOICES);
      if (unseeded.has('hsp_erp_v29_fixed_assets') && localStorage.getItem('hsp_erp_v29_fixedAssets') === null) {
        setFixedAssets(seed.INITIAL_FIXED_ASSETS);
      }
      if (unseeded.has('hsp_erp_v29_ccdc_tools') && localStorage.getItem('hsp_erp_v29_prepaidTools') === null) {
        setPrepaidTools(seed.INITIAL_CCDC_TOOLS);
      }
      if (unseeded.has('hsp_erp_v29_payroll_records')) setPayrollRecords(seed.INITIAL_PAYROLL_RECORDS);
      if (unseeded.has('hsp_erp_v29_attendanceMatrices')) setAttendanceMatrices(seed.INITIAL_ATTENDANCE_MATRICES);
      if (unseeded.has('hsp_erp_v29_output_invoices')) setOutputInvoices(seed.INITIAL_OUTPUT_INVOICES);
      if (unseeded.has('hsp_erp_v29_shareholder_equity_logs')) setShareholderEquityLogs(seed.INITIAL_SHAREHOLDER_EQUITY_LOGS);
      if (unseeded.has('hsp_erp_v29_compliance_docs')) setComplianceDocs(seed.INITIAL_COMPLIANCE_DOCS);
      if (unseeded.has('hsp_erp_v29_maintenance_logs')) setMaintenanceLogs(seed.INITIAL_MAINTENANCE_LOGS);
      if (unseeded.has('hsp_erp_v29_bank_loans')) setBankLoans(seed.INITIAL_BANK_LOANS);
      if (unseeded.has('hsp_erp_v29_audit_logs')) setAuditLogs(seed.INITIAL_AUDIT_LOGS);
      if (unseeded.has('hsp_erp_v29_tankDeliveries')) setTankDeliveries(seed.INITIAL_TANK_DELIVERIES);
      if (unseeded.has('hsp_erp_v29_dailyReconciliations')) setDailyReconciliations(seed.INITIAL_DAILY_RECONCILIATIONS);
      if (unseeded.has('hsp_erp_v29_salesInvoices')) setSalesInvoices(seed.INITIAL_SALES_INVOICES);
      if (unseeded.has('hsp_erp_v29_purchaseInvoices')) setPurchaseInvoices(seed.INITIAL_PURCHASE_INVOICES);
      if (unseeded.has('hsp_erp_v29_supplierDiscountLogs')) setSupplierDiscountLogs(seed.INITIAL_SUPPLIER_DISCOUNT_LOGS);
      if (unseeded.has('hsp_erp_v29_marketIntelCache')) setMarketIntelCache(seed.INITIAL_MARKET_INTEL_CACHE);
      if (unseeded.has('hsp_erp_v29_gcsBulletins')) setGcsBulletins(seed.INITIAL_GCS_BULLETINS);
      unseeded.clear();
    });
    return () => { active = false; };
  }, []);

  // State: Bản tin Giá Cơ Sở (GCS) & Đối nghịch Đầu mối (hsp_erp_v29_gcsBulletins)
  const [gcsBulletins, setGcsBulletins] = useModeAwareState('gcsBulletins', []);

  // State dùng chung cho bảng tính GCS & Intraday MOPS Estimator (Supabase mode: in-memory 100%, đánh dấu __isDefaultSeed tới khi hydrate từ DB)
  const [gcsMarketState, setGcsMarketState] = useState(() => {
    if (isSupabaseMode()) {
      cleanupLegacyPriceLocalCaches();
      return buildDefaultGcsSeedState();
    }
    return safeGetItem('gcsMarketState', normalizeGcsMarketState({}, SAMPLE_GCS_BULLETIN_1711));
  });
  const gcsMarketStateRef = useRef(gcsMarketState);
  gcsMarketStateRef.current = gcsMarketState;

  const [isMarketSnapshotsHydrated, setIsMarketSnapshotsHydrated] = useState(() => !isSupabaseMode());
  const isMarketSnapshotsHydratedRef = useRef(isMarketSnapshotsHydrated);
  isMarketSnapshotsHydratedRef.current = isMarketSnapshotsHydrated;

  useEffect(() => {
    if (!isSupabaseMode()) {
      safeSetItem('gcsMarketState', gcsMarketState);
    }
  }, [gcsMarketState]);

  // Chuẩn hóa safeSystemConfig qua adminComplianceService (Supabase mode: 0 Mock pháp nhân / TK NH giả)
  const safeSystemConfig = useMemo(
    () =>
      buildSafeSystemConfig({
        systemConfig,
        INITIAL_SYSTEM_CONFIG,
        INITIAL_DEPOT_FREIGHT_MATRIX,
        stations,
        bccContracts,
        pumpNozzles,
        tankBaremTables,
        fuelCategories,
        chartOfAccounts,
        accountingLockDate,
      }),
    [systemConfig, stations, bccContracts, pumpNozzles, tankBaremTables, fuelCategories, chartOfAccounts, accountingLockDate]
  );

  // Safe State Migration (Local-only): Tự động bổ sung mặt hàng DO-0001S, bồn B4 và vòi bơm P7-V13 nếu chưa có
  useEffect(() => {
    if (isSupabaseMode()) return;
    // 1. itemsCatalog: Bổ sung DO-0001S
    setItemsCatalog((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      if (!list.some((it) => it.item_code === 'DO-0001S')) {
        const doItem = INITIAL_ITEMS_CATALOG.find((it) => it.item_code === 'DO-0001S');
        if (doItem) return [...list, doItem];
      }
      return prev;
    });

    // 2. tankBaremTables: Bổ sung bồn B4 tank-ch01-do0001s
    setTankBaremTables((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      if (!list.some((tb) => tb.id === 'tank-ch01-do0001s' || tb.tank_code === 'B4-DO0001S')) {
        const b4 = INITIAL_TANK_BAREM_TABLES.find((tb) => tb.id === 'tank-ch01-do0001s');
        if (b4) return [...list, b4];
      }
      return prev;
    });

    // 3. tankLogs: Bổ sung tank log mẫu cho Bồn 4 (chỉ ở Local/Dev)
    if (!import.meta.env.PROD && devSeeds?.INITIAL_TANK_LOGS) {
      setTankLogs((prev) => {
        const list = Array.isArray(prev) ? prev : [];
        if (!list.some((tl) => tl.tank_id === 'tank-ch01-do0001s' || tl.id === 5)) {
          const log5 = devSeeds.INITIAL_TANK_LOGS.find((tl) => tl.id === 5);
          if (log5) return [...list, log5];
        }
        return prev;
      });
    }

    // 4. shiftLogs: Bổ sung Vòi 13 (DO-0001S) cho ca Trạm 01 nếu chưa có
    setShiftLogs((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      let updated = false;
      const nextList = list.map((s) => {
        if (sameStationId(s.station_id, 1) && Array.isArray(s.nozzle_readings)) {
          if (!s.nozzle_readings.some((nz) => nz.nozzle_no === 13 || nz.fuel_type === 'DO_0001S')) {
            updated = true;
            const updatedReadings = [
              ...s.nozzle_readings,
              {
                pump_no: 7,
                nozzle_no: 13,
                fuel_type: 'DO_0001S',
                fuel_label: 'Dầu DO 0,001S-V (Trụ 7 - Vòi 13)',
                is_internal: false,
                mech_open: 12500,
                mech_close: 12850,
                elec_open: 45200.125,
                elec_close: 45550.125,
                venting_liters: 0,
                unit_price: 28140,
              },
            ];
            return computeShiftMetrics({ ...s, nozzle_readings: updatedReadings }, DEFAULT_RETAIL_PRICES);
          }
        }
        return s;
      });
      return updated ? nextList : prev;
    });
  }, [setItemsCatalog, setTankBaremTables, setTankLogs, setShiftLogs, devSeeds]);

  // Helper kiểm tra ngày chứng từ có nằm trong kỳ đã khóa sổ kế toán (lockDate) hay không (fail-closed)
  const isPeriodLocked = useCallback(
    (dateStr) => {
      const lockDate = safeSystemConfig?.accountingTax?.lockDate;
      return checkPeriodLockedStrict(dateStr, lockDate);
    },
    [safeSystemConfig]
  );

  // Quản lý Trạng thái Đồng bộ Supabase Live vs Local Demo (Đợt 3A — Single Source of Truth)
  const [syncMode, setSyncMode] = useState(getSyncMode);
  const [lastSyncedAt, setLastSyncedAt] = useState(() => new Date().toISOString());
  const [isSyncing, setIsSyncing] = useState(false);
  const opsLookupRef = useRef({ stations: [], tanks: [] });
  opsLookupRef.current = { stations, tanks: tankBaremTables };
  const lastOpsFocusRefreshRef = useRef(0);

  const mergeByIdDesc = (prevList, nextList, dateField = 'created_at') => {
    const map = new Map((Array.isArray(prevList) ? prevList : []).map((x) => [String(x.id), x]));
    (Array.isArray(nextList) ? nextList : []).forEach((x) => {
      if (x?.id !== undefined && x?.id !== null) map.set(String(x.id), x);
    });
    return Array.from(map.values()).sort((a, b) =>
      String(b?.[dateField] || '').localeCompare(String(a?.[dateField] || '')) ||
      String(b?.created_at || '').localeCompare(String(a?.created_at || ''))
    );
  };

  const refreshStationOperations = useCallback(
    async ({ companyIdOverride = null, silent = false, daysShift = 45, daysOther = 60 } = {}) => {
      if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return null;
      const companyId = companyIdOverride || userProfile?.company_id || null;
      if (!companyId) return null;
      if (!silent) setIsSyncing(true);
      try {
        const { stations: stList, tanks: tkList } = opsLookupRef.current;
        const { shiftsRes, tankOpsRes, cashReqRes } = await fetchAllStationOperationsBundle({
          companyId,
          stationsById: stList,
          tanksById: tkList,
          daysShift,
          daysOther,
        });

        if (!shiftsRes?.error) setShiftLogs(shiftsRes.data || []);
        if (!tankOpsRes?.error) {
          setTankLogs(tankOpsRes.tankLogs || []);
          setTankDeliveries(tankOpsRes.tankDeliveries || []);
        }
        if (!cashReqRes?.error) {
          setRequests(cashReqRes.requests || []);
          setCashDeposits(cashReqRes.cashDeposits || []);
          setCashCountLogs(cashReqRes.cashCountLogs || []);
          setStationSafeCashSummary(cashReqRes.safeCashSummary || []);
        }
        setOpsHydrated(true);
        setLastSyncedAt(new Date().toISOString());
        return { shiftsRes, tankOpsRes, cashReqRes };
      } catch (err) {
        console.warn('[DataContext] Lỗi tải vận hành trạm Đợt 3A:', err);
        return null;
      } finally {
        if (!silent) setTimeout(() => setIsSyncing(false), 300);
      }
    },
    [userProfile?.company_id, setShiftLogs, setTankLogs, setTankDeliveries, setRequests, setCashDeposits, setCashCountLogs]
  );

  const loadMoreShifts = useCallback(
    async (beforeDate = null, days = 45) => {
      const companyId = userProfile?.company_id || null;
      if (!isSupabaseMode() || !companyId) return [];
      const oldest = beforeDate || (shiftLogs.length > 0 ? shiftLogs[shiftLogs.length - 1]?.shift_date : null);
      const res = await loadMoreShiftLogs({ companyId, beforeDate: oldest, days, stationsById: opsLookupRef.current.stations });
      if (!res?.error && Array.isArray(res.data) && res.data.length > 0) {
        setShiftLogs((prev) => mergeByIdDesc(prev, res.data, 'shift_date'));
      }
      return res?.data || [];
    },
    [userProfile?.company_id, shiftLogs, setShiftLogs]
  );

  const loadMoreTankOps = useCallback(
    async (beforeDate = null, days = 60) => {
      const companyId = userProfile?.company_id || null;
      if (!isSupabaseMode() || !companyId) return { tankLogs: [], tankDeliveries: [] };
      const oldest = beforeDate || tankLogs[tankLogs.length - 1]?.log_date || tankDeliveries[tankDeliveries.length - 1]?.delivery_date;
      if (!oldest) return { tankLogs: [], tankDeliveries: [] };
      const res = await loadMoreTankOperations({
        companyId,
        beforeDate: oldest,
        days,
        stationsById: opsLookupRef.current.stations,
        tanksById: opsLookupRef.current.tanks,
      });
      if (res.tankLogs?.length) setTankLogs((prev) => mergeByIdDesc(prev, res.tankLogs, 'log_date'));
      if (res.tankDeliveries?.length) setTankDeliveries((prev) => mergeByIdDesc(prev, res.tankDeliveries, 'delivery_date'));
      return res;
    },
    [userProfile?.company_id, tankLogs, tankDeliveries, setTankLogs, setTankDeliveries]
  );

  const loadMoreCashAndRequests = useCallback(
    async (beforeDate = null, days = 60) => {
      const companyId = userProfile?.company_id || null;
      if (!isSupabaseMode() || !companyId) return { requests: [], cashDeposits: [], cashCountLogs: [] };
      const oldest = beforeDate || cashDeposits[cashDeposits.length - 1]?.deposit_date || cashCountLogs[cashCountLogs.length - 1]?.count_date;
      if (!oldest) return { requests: [], cashDeposits: [], cashCountLogs: [] };
      const res = await loadMoreStationCashAndRequests({
        companyId,
        beforeDate: oldest,
        days,
        stationsById: opsLookupRef.current.stations,
      });
      if (res.requests?.length) setRequests((prev) => mergeByIdDesc(prev, res.requests, 'created_at'));
      if (res.cashDeposits?.length) setCashDeposits((prev) => mergeByIdDesc(prev, res.cashDeposits, 'deposit_date'));
      if (res.cashCountLogs?.length) setCashCountLogs((prev) => mergeByIdDesc(prev, res.cashCountLogs, 'count_date'));
      return res;
    },
    [userProfile?.company_id, cashDeposits, cashCountLogs, setRequests, setCashDeposits, setCashCountLogs]
  );

  const lastAcctFocusRefreshRef = useRef(0);

  const refreshAccountingPeriod = useCallback(
    async ({ companyIdOverride = null, periodMonthOverride = null, silent = false } = {}) => {
      if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return null;
      const companyId = companyIdOverride || userProfile?.company_id || null;
      if (!companyId) return null;
      const targetMonth = periodMonthOverride || selectedAccountingMonth || getCurrentMonthVN();
      if (!silent) setIsSyncing(true);
      try {
        const bundle = await fetchAccountingPeriodBundle({
          companyId,
          periodMonth: targetMonth,
          stationsById: opsLookupRef.current.stations,
        });
        if (bundle) {
          if (bundle.purchaseInvoices !== null) setPurchaseInvoices(bundle.purchaseInvoices);
          if (bundle.salesInvoices !== null) setSalesInvoices(bundle.salesInvoices);
          if (bundle.dailyReconciliations !== null) setDailyReconciliations(bundle.dailyReconciliations);
          if (bundle.voucherVault !== null) setVoucherVault(bundle.voucherVault);
          if (bundle.manualJournalEntries !== null) setManualJournalEntries(bundle.manualJournalEntries);
          if (bundle.bankLoans !== null) setBankLoans(bundle.bankLoans);
          if (bundle.creditTransactions !== null) setCreditTransactions(bundle.creditTransactions);
          if (bundle.b2bCustomers !== null) setRawCustomers(bundle.b2bCustomers);
          if (bundle.fixedAssets !== null) setFixedAssets(bundle.fixedAssets);
          if (bundle.prepaidTools !== null) setPrepaidTools(bundle.prepaidTools);
          if (bundle.b09Notes !== null) setB09Notes(bundle.b09Notes);
          if (bundle.bccSettlements !== null) setBccSettlements(bundle.bccSettlements);
          if (bundle.gdtInvoices !== null) setGdtInvoices(bundle.gdtInvoices);
          if (bundle.accountingLockDate !== undefined) setAccountingLockDate(bundle.accountingLockDate);
        }
        setAccountingHydrated(true);
        setLastSyncedAt(new Date().toISOString());
        return bundle;
      } catch (err) {
        console.warn('[DataContext] Lỗi tải dữ liệu kế toán Đợt 3B:', err);
        return null;
      } finally {
        if (!silent) setTimeout(() => setIsSyncing(false), 300);
      }
    },
    [
      userProfile?.company_id,
      selectedAccountingMonth,
      setPurchaseInvoices,
      setSalesInvoices,
      setDailyReconciliations,
      setVoucherVault,
      setManualJournalEntries,
      setBankLoans,
      setCreditTransactions,
      setRawCustomers,
      setFixedAssets,
      setPrepaidTools,
      setB09Notes,
      setBccSettlements,
      setGdtInvoices,
      setAccountingLockDate,
    ]
  );

  const lastAdminFocusRefreshRef = useRef(0);

  const refreshAdminComplianceBundle = useCallback(
    async ({ companyIdOverride = null, periodMonthOverride = null, silent = false } = {}) => {
      if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return null;
      const targetCompanyId = companyIdOverride || userProfile?.company_id || null;
      if (!targetCompanyId) return null;
      const targetMonth = periodMonthOverride || selectedAccountingMonth || getCurrentMonthVN();
      try {
        const bundle = await fetchAdminComplianceBundle({
          companyId: targetCompanyId,
          periodMonth: targetMonth,
          actorRole: userProfile?.role_code || userProfile?.role || '',
        });
        if (!bundle.error) {
          if (bundle.systemConfig) {
            setSystemConfig(bundle.systemConfig);
            const extraCfg = bundle.systemConfig?.extra_config || {};
            if (extraCfg.opening_balances && typeof extraCfg.opening_balances === 'object') {
              setRawOpeningBalances(extraCfg.opening_balances);
            }
            if (Array.isArray(extraCfg.shareholder_equity_logs)) {
              setShareholderEquityLogs(extraCfg.shareholder_equity_logs);
            }
            if (Array.isArray(extraCfg.bank_reconciled_ids)) {
              setBankReconciledIds(extraCfg.bank_reconciled_ids);
            }
            if (Array.isArray(extraCfg.matched_debt_vouchers)) {
              setMatchedDebtVouchers(extraCfg.matched_debt_vouchers);
            }
            if (extraCfg.monthly_closing_steps && typeof extraCfg.monthly_closing_steps === 'object') {
              setMonthlyClosingSteps(extraCfg.monthly_closing_steps);
            }
            if (extraCfg.office_cost_allocation_config && typeof extraCfg.office_cost_allocation_config === 'object') {
              setOfficeCostAllocationConfig(extraCfg.office_cost_allocation_config);
            }
            if (Array.isArray(extraCfg.lube_inventory)) {
              setLubeInventory(extraCfg.lube_inventory);
            }
            if (Array.isArray(extraCfg.xml_input_invoices)) {
              setXmlInputInvoices(extraCfg.xml_input_invoices);
            }
            if (Array.isArray(extraCfg.output_invoices)) {
              setOutputInvoices(extraCfg.output_invoices);
            }
          }
          setStaffList(bundle.employees || []);
          if (bundle.attendanceMatrix) {
            setAttendanceMatrices((prev) => ({ ...(prev || {}), [targetMonth]: bundle.attendanceMatrix }));
          }
          setPayrollRecords(bundle.payrollRecords || []);
          setComplianceDocs(bundle.complianceDocs || []);
          setMaintenanceLogs(bundle.maintenanceLogs || []);
          setTasks(bundle.tasks || []);
          setSupplierDiscountLogs(bundle.supplierDiscountLogs || []);
          setSupplierQuotes(bundle.supplierDiscountLogs || []);
          if (bundle.accountantVault) setEncryptedAccountantVault(bundle.accountantVault);
          setAuditLogs(bundle.auditLogs || []);
          setAdminComplianceHydrated(true);
        }
        return bundle;
      } catch (err) {
        if (!silent) console.warn('[DataContext] Lỗi tải dữ liệu Đợt 3C:', err);
        return null;
      }
    },
    [
      userProfile?.company_id,
      userProfile?.role_code,
      userProfile?.role,
      selectedAccountingMonth,
      setSystemConfig,
      setRawOpeningBalances,
      setShareholderEquityLogs,
      setBankReconciledIds,
      setMatchedDebtVouchers,
      setMonthlyClosingSteps,
      setOfficeCostAllocationConfig,
      setLubeInventory,
      setXmlInputInvoices,
      setOutputInvoices,
      setStaffList,
      setAttendanceMatrices,
      setPayrollRecords,
      setComplianceDocs,
      setMaintenanceLogs,
      setTasks,
      setSupplierDiscountLogs,
      setSupplierQuotes,
      setEncryptedAccountantVault,
      setAuditLogs,
    ]
  );

  // Hydrate + 1 kênh Realtime gộp 7 bảng Đợt 3C (debounce 300ms) + visibilitychange throttle 30s
  useEffect(() => {
    if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return undefined;
    const companyId = userProfile?.company_id;
    if (!companyId) {
      setSystemConfig({});
      setStaffList([]);
      setAttendanceMatrices({});
      setPayrollRecords([]);
      setComplianceDocs([]);
      setMaintenanceLogs([]);
      setTasks([]);
      setSupplierDiscountLogs([]);
      setSupplierQuotes([]);
      setEncryptedAccountantVault(INITIAL_ACCOUNTANT_VAULT);
      setAuditLogs([]);
      setAdminComplianceHydrated(false);
      return undefined;
    }

    refreshAdminComplianceBundle({ companyIdOverride: companyId, periodMonthOverride: selectedAccountingMonth, silent: true });

    const unsubAdmin = subscribeAdminComplianceRealtime(
      companyId,
      () => {
        refreshAdminComplianceBundle({ companyIdOverride: companyId, periodMonthOverride: selectedAccountingMonth, silent: true });
      },
      300
    );

    const handleAdminVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastAdminFocusRefreshRef.current < 30000) return;
      lastAdminFocusRefreshRef.current = now;
      refreshAdminComplianceBundle({ companyIdOverride: companyId, periodMonthOverride: selectedAccountingMonth, silent: true });
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleAdminVisibility);
      document.addEventListener('visibilitychange', handleAdminVisibility);
    }

    return () => {
      if (typeof unsubAdmin === 'function') unsubAdmin();
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleAdminVisibility);
        document.removeEventListener('visibilitychange', handleAdminVisibility);
      }
    };
  }, [
    userProfile?.company_id,
    selectedAccountingMonth,
    refreshAdminComplianceBundle,
    setSystemConfig,
    setStaffList,
    setAttendanceMatrices,
    setPayrollRecords,
    setComplianceDocs,
    setMaintenanceLogs,
    setTasks,
    setSupplierDiscountLogs,
    setSupplierQuotes,
    setEncryptedAccountantVault,
    setAuditLogs,
  ]);

  const refreshSyncData = useCallback(async () => {
    if (isSupabaseMode()) {
      await Promise.all([
        refreshStationInfrastructure(userProfile?.company_id),
        refreshStationOperations({ companyIdOverride: userProfile?.company_id }),
        refreshAccountingPeriod({ companyIdOverride: userProfile?.company_id }),
        refreshAdminComplianceBundle({ companyIdOverride: userProfile?.company_id }),
      ]);
      return;
    }
    setLastSyncedAt(new Date().toISOString());
  }, [
    userProfile?.company_id,
    refreshStationInfrastructure,
    refreshStationOperations,
    refreshAccountingPeriod,
    refreshAdminComplianceBundle,
  ]);

  // Hydrate + 1 kênh Realtime gộp Kế toán lõi + Kho HĐĐT theo cửa sổ kỳ selectedAccountingMonth + visibilitychange throttle 30s
  useEffect(() => {
    if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return undefined;
    const companyId = userProfile?.company_id;
    if (!companyId) {
      setPurchaseInvoices([]);
      setSalesInvoices([]);
      setDailyReconciliations([]);
      setVoucherVault([]);
      setManualJournalEntries([]);
      setBankLoans([]);
      setCreditTransactions([]);
      setRawCustomers([]);
      setFixedAssets([]);
      setPrepaidTools([]);
      setB09Notes([]);
      setBccSettlements([]);
      setGdtInvoices([]);
      setAccountingLockDate(null);
      setAccountingHydrated(false);
      return undefined;
    }

    refreshAccountingPeriod({ companyIdOverride: companyId, periodMonthOverride: selectedAccountingMonth, silent: true });

    const unsubAcct = subscribeAccountingCoreRealtime(companyId, () => {
      refreshAccountingPeriod({ companyIdOverride: companyId, periodMonthOverride: selectedAccountingMonth, silent: true });
    });
    const unsubGdt = subscribeGdtInvoicesRealtime(companyId, () => {
      refreshAccountingPeriod({ companyIdOverride: companyId, periodMonthOverride: selectedAccountingMonth, silent: true });
    });

    const handleAcctVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastAcctFocusRefreshRef.current < 30000) return;
      lastAcctFocusRefreshRef.current = now;
      refreshAccountingPeriod({ companyIdOverride: companyId, periodMonthOverride: selectedAccountingMonth, silent: true });
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleAcctVisibility);
      document.addEventListener('visibilitychange', handleAcctVisibility);
    }

    return () => {
      if (typeof unsubAcct === 'function') unsubAcct();
      if (typeof unsubGdt === 'function') unsubGdt();
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleAcctVisibility);
        document.removeEventListener('visibilitychange', handleAcctVisibility);
      }
    };
  }, [
    userProfile?.company_id,
    selectedAccountingMonth,
    refreshAccountingPeriod,
    setPurchaseInvoices,
    setSalesInvoices,
    setDailyReconciliations,
    setVoucherVault,
    setManualJournalEntries,
    setBankLoans,
    setCreditTransactions,
    setRawCustomers,
    setFixedAssets,
    setPrepaidTools,
    setB09Notes,
    setBccSettlements,
    setGdtInvoices,
    setAccountingLockDate,
  ]);

  // Hydrate + 1 kênh Realtime gộp 6 bảng Đợt 3A (debounce 300ms) + visibilitychange/focus throttle 30s
  useEffect(() => {
    if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return undefined;
    const companyId = userProfile?.company_id;
    if (!companyId) {
      setShiftLogs([]);
      setTankLogs([]);
      setTankDeliveries([]);
      setRequests([]);
      setCashDeposits([]);
      setCashCountLogs([]);
      setStationSafeCashSummary([]);
      setOpsHydrated(false);
      return undefined;
    }

    refreshStationOperations({ companyIdOverride: companyId, silent: true });

    const unsubOps = subscribeStationOperationsRealtime(
      companyId,
      ({ tables }) => {
        refreshStationOperations({ companyIdOverride: companyId, silent: true });
        if (tables?.includes('shift_logs') || tables?.includes('tank_deliveries')) {
          refreshStationInfrastructure(companyId);
        }
      },
      300
    );

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastOpsFocusRefreshRef.current < 30000) return;
      lastOpsFocusRefreshRef.current = now;
      refreshStationOperations({ companyIdOverride: companyId, silent: true });
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleVisibilityOrFocus);
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    }

    return () => {
      if (typeof unsubOps === 'function') unsubOps();
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleVisibilityOrFocus);
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      }
    };
  }, [
    userProfile?.company_id,
    refreshStationOperations,
    refreshStationInfrastructure,
    setShiftLogs,
    setTankLogs,
    setTankDeliveries,
    setRequests,
    setCashDeposits,
    setCashCountLogs,
  ]);

  const addItemCatalog = async (itemData) => {
    const rawCode = String(itemData.item_code || '').trim().toUpperCase();
    if (!rawCode) {
      return { success: false, error: 'Mã VTHH không được để trống!' };
    }
    const duplicate = (itemsCatalog || []).some(
      (it) => it.item_code?.toUpperCase() === rawCode
    );
    if (duplicate) {
      return { success: false, error: `Mã VTHH "${rawCode}" đã tồn tại trên hệ thống!` };
    }
    if (isSupabaseMode()) {
      const res = await upsertFuelCategoryRemote({
        companyId: userProfile?.company_id,
        item: { ...itemData, item_code: rawCode },
      });
      if (!res?.ok) {
        return { success: false, error: res?.error || 'Không thể lưu mã VTHH vào Supabase.' };
      }
      const saved = res.data;
      setItemsCatalog((prev) => [saved, ...(Array.isArray(prev) ? prev.filter((x) => x.id !== saved.id && x.item_code !== saved.item_code) : [])]);
      setFuelCategories((prev) => [saved, ...(Array.isArray(prev) ? prev.filter((x) => x.id !== saved.id && x.item_code !== saved.item_code) : [])]);
      logAuditEvent({
        action: 'CREATE_ITEM_CATALOG',
        action_name: 'Thêm mới mã Danh mục VTHH & CCDC',
        module: 'DANH_MUC_VTHH',
        target_id: saved.item_code,
        details: `Tạo mới mã [${saved.item_code}] ${saved.item_name} (${saved.item_type})`,
        before_data: null,
        after_data: saved,
        is_sensitive: false,
      });
      return { success: true, item: saved };
    }
    const newItem = {
      id: `item-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      item_code: rawCode,
      item_name: String(itemData.item_name || '').trim(),
      item_type: itemData.item_type || 'HANG_HOA',
      item_group: String(itemData.item_group || 'Chung').trim(),
      unit: String(itemData.unit || 'Cái').trim(),
      conversion_unit: String(itemData.conversion_unit || '').trim(),
      conversion_rate: Number(itemData.conversion_rate || 1),
      vat_rate: itemData.vat_rate || '10',
      env_tax_per_unit: Number(itemData.env_tax_per_unit || 0),
      warehouse_account: itemData.warehouse_account || '',
      revenue_account: itemData.revenue_account || '',
      expense_cogs_account: itemData.expense_cogs_account || '',
      costing_method: itemData.costing_method || 'BQGQ',
      min_stock: Number(itemData.min_stock || 0),
      is_active: itemData.is_active !== false,
      created_at: new Date().toISOString(),
    };
    setItemsCatalog((prev) => [newItem, ...(Array.isArray(prev) ? prev : [])]);

    logAuditEvent({
      action: 'CREATE_ITEM_CATALOG',
      action_name: 'Thêm mới mã Danh mục VTHH & CCDC',
      module: 'DANH_MUC_VTHH',
      target_id: newItem.item_code,
      details: `Tạo mới mã [${newItem.item_code}] ${newItem.item_name} (${newItem.item_type})`,
      before_data: null,
      after_data: newItem,
      is_sensitive: false,
    });

    return { success: true, item: newItem };
  };

  const updateItemCatalog = async (id, updatedFields) => {
    const existing = (itemsCatalog || []).find((it) => it.id === id);
    if (!existing) {
      return { success: false, error: 'Không tìm thấy mã VTHH cần chỉnh sửa!' };
    }

    if (updatedFields.item_code) {
      const newCode = String(updatedFields.item_code).trim().toUpperCase();
      const duplicate = (itemsCatalog || []).some(
        (it) => it.id !== id && it.item_code?.toUpperCase() === newCode
      );
      if (duplicate) {
        return { success: false, error: `Mã VTHH "${newCode}" đã được sử dụng bởi mặt hàng khác!` };
      }
      updatedFields.item_code = newCode;
    }

    if (isSupabaseMode()) {
      const res = await upsertFuelCategoryRemote({
        companyId: userProfile?.company_id,
        item: { ...existing, ...updatedFields, id },
      });
      if (!res?.ok) {
        return { success: false, error: res?.error || 'Không thể cập nhật mã VTHH trên Supabase.' };
      }
      const saved = res.data;
      setItemsCatalog((prev) => (Array.isArray(prev) ? prev : []).map((it) => (it.id === id ? saved : it)));
      setFuelCategories((prev) => (Array.isArray(prev) ? prev : []).map((it) => (it.id === id ? saved : it)));
      logAuditEvent({
        action: 'UPDATE_ITEM_CATALOG',
        action_name: 'Cập nhật mã Danh mục VTHH & CCDC',
        module: 'DANH_MUC_VTHH',
        target_id: saved.item_code,
        details: `Cập nhật thông tin mã [${existing.item_code}]`,
        before_data: existing,
        after_data: saved,
        is_sensitive: false,
      });
      return { success: true, item: saved };
    }

    setItemsCatalog((prev) =>
      (Array.isArray(prev) ? prev : []).map((it) =>
        it.id === id
          ? {
              ...it,
              ...updatedFields,
              conversion_rate: Number(updatedFields.conversion_rate !== undefined ? updatedFields.conversion_rate : it.conversion_rate || 1),
              env_tax_per_unit: Number(updatedFields.env_tax_per_unit !== undefined ? updatedFields.env_tax_per_unit : it.env_tax_per_unit || 0),
              min_stock: Number(updatedFields.min_stock !== undefined ? updatedFields.min_stock : it.min_stock || 0),
              updated_at: new Date().toISOString(),
            }
          : it
      )
    );

    logAuditEvent({
      action: 'UPDATE_ITEM_CATALOG',
      action_name: 'Cập nhật mã Danh mục VTHH & CCDC',
      module: 'DANH_MUC_VTHH',
      target_id: updatedFields.item_code || existing.item_code,
      details: `Cập nhật thông tin mã [${existing.item_code}]`,
      before_data: existing,
      after_data: { ...existing, ...updatedFields },
      is_sensitive: false,
    });

    return { success: true };
  };

  const toggleItemCatalogStatus = async (id) => {
    const existing = (itemsCatalog || []).find((it) => it.id === id);
    if (!existing) return { success: false };

    const nextStatus = !existing.is_active;
    if (isSupabaseMode()) {
      const res = await toggleFuelCategoryStatusRemote({
        companyId: userProfile?.company_id,
        id,
        isActive: nextStatus,
      });
      if (!res?.ok) return { success: false, error: res?.error || 'Không thể đổi trạng thái trên Supabase.' };
      setItemsCatalog((prev) => (Array.isArray(prev) ? prev : []).map((it) => (it.id === id ? { ...it, is_active: nextStatus } : it)));
      setFuelCategories((prev) => (Array.isArray(prev) ? prev : []).map((it) => (it.id === id ? { ...it, is_active: nextStatus } : it)));
    } else {
      setItemsCatalog((prev) =>
        (Array.isArray(prev) ? prev : []).map((it) =>
          it.id === id ? { ...it, is_active: nextStatus, updated_at: new Date().toISOString() } : it
        )
      );
    }

    logAuditEvent({
      action: 'TOGGLE_ITEM_CATALOG_STATUS',
      action_name: nextStatus ? 'Kích hoạt lại mã VTHH' : 'Ngừng theo dõi mã VTHH',
      module: 'DANH_MUC_VTHH',
      target_id: existing.item_code,
      details: `${nextStatus ? 'Mở lại' : 'Ngừng theo dõi'} mã [${existing.item_code}]`,
      before_data: { is_active: existing.is_active },
      after_data: { is_active: nextStatus },
      is_sensitive: false,
    });

    return { success: true, nextStatus };
  };
  const [loadingData, setLoadingData] = useState(false);

  // addComplianceDoc, updateComplianceDoc, deleteComplianceDoc, addMaintenanceLog, deleteMaintenanceLog,
  // logAuditEvent, updateSystemConfig, addSupplierDiscountLog được ủy quyền qua createAdminComplianceActions (adminComplianceService.js)
  // addBankLoan, updateBankLoan, deleteBankLoan, settleBankLoan được ủy quyền qua createAccountingBccActions (bccSettlementService.js)

  // Helper thêm Bản tin GCS đầu mối mới
  const addGcsBulletin = useCallback((newBulletin) => {
    if (!newBulletin) return null;
    const item = {
      ...newBulletin,
      id: newBulletin.id || `gcs-${newBulletin.bulletin_date || getTodayVN()}`,
      updated_at: new Date().toISOString(),
    };
    setGcsBulletins((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      const filtered = list.filter((b) => b.id !== item.id);
      return [item, ...filtered];
    });
    return item;
  }, [setGcsBulletins, devSeeds]);

  // Helper Hydrate state bảng GCS từ Supabase market_snapshots (DB là Single Source of Truth)
  const hydrateGcsMarketSnapshot = useCallback((snapshotRow) => {
    const normalized = normalizeRemoteGcsSnapshot(snapshotRow);
    if (!normalized) return null;
    gcsMarketStateRef.current = normalized;
    setGcsMarketState(normalized);
    return normalized;
  }, []);

  // Helper Hydrate snapshot thị trường từ Supabase market_snapshots (DB là Single Source of Truth)
  const hydrateMarketIntelSnapshot = useCallback((snapshotRow) => {
    const normalized = normalizeRemoteTickerSnapshot(snapshotRow, marketIntelCacheRef.current);
    if (!normalized) return null;
    marketIntelCacheRef.current = normalized;
    setMarketIntelCache(normalized);
    return normalized;
  }, []);

  // Đọc đồng thời WORLD_MACRO_TICKERS & GCS_MARKET_STATE từ Supabase
  const refreshMarketSnapshots = useCallback(async (companyIdOverride = null) => {
    if (!isSupabaseMode()) {
      isMarketSnapshotsHydratedRef.current = true;
      setIsMarketSnapshotsHydrated(true);
      return { tickerSnapshot: null, gcsSnapshot: null };
    }
    const targetCompanyId = companyIdOverride || userProfile?.company_id || null;
    if (!targetCompanyId) return { tickerSnapshot: null, gcsSnapshot: null };

    const res = await fetchMarketSnapshots(targetCompanyId);
    if (!res.error) {
      if (res.tickerSnapshot) hydrateMarketIntelSnapshot(res.tickerSnapshot);
      if (res.gcsSnapshot) hydrateGcsMarketSnapshot(res.gcsSnapshot);
      isMarketSnapshotsHydratedRef.current = true;
      setIsMarketSnapshotsHydrated(true);
    }
    return res;
  }, [userProfile?.company_id, hydrateMarketIntelSnapshot, hydrateGcsMarketSnapshot]);

  // Tự động hydrate & lắng nghe Realtime trên public.market_snapshots theo company_id
  useEffect(() => {
    if (!isSupabaseMode()) return undefined;
    cleanupLegacyPriceLocalCaches();
    const companyId = userProfile?.company_id;
    if (!companyId) {
      isMarketSnapshotsHydratedRef.current = false;
      setIsMarketSnapshotsHydrated(false);
      return undefined;
    }

    isMarketSnapshotsHydratedRef.current = false;
    setIsMarketSnapshotsHydrated(false);
    refreshMarketSnapshots(companyId);

    return subscribeMarketSnapshotsRealtime(companyId, (evt) => {
      const row = evt?.new;
      if (row && row.payload && typeof row.payload === 'object') {
        if (row.snapshot_key === GCS_SNAPSHOT_KEY) {
          hydrateGcsMarketSnapshot(row);
          return;
        }
        if (MARKET_SNAPSHOT_KEY_ALIASES.includes(row.snapshot_key)) {
          hydrateMarketIntelSnapshot(row);
          return;
        }
      }
      refreshMarketSnapshots(companyId);
    });
  }, [userProfile?.company_id, refreshMarketSnapshots, hydrateGcsMarketSnapshot, hydrateMarketIntelSnapshot]);

  // Helper Lưu state bảng GCS (chỉ upsert GCS_MARKET_STATE khi người dùng chủ động lưu & đã hydrate, cấm ghi đè seed)
  const saveGcsMarketState = useCallback(async (updaterOrState, { syncRemote = true, userInitiated = false } = {}) => {
    const { state, syncResult } = await persistGcsMarketState({
      currentState: gcsMarketStateRef.current,
      updaterOrState,
      syncRemote,
      userInitiated,
      isHydrated: isMarketSnapshotsHydratedRef.current,
      userProfile,
    });
    gcsMarketStateRef.current = state;
    setGcsMarketState(state);
    if (!isSupabaseMode()) safeSetItem('gcsMarketState', state);
    return { ...state, __syncResult: syncResult };
  }, [userProfile]);

  // Helper cập nhật bản tin GCS mới nhất (VD: sửa nhanh inline)
  const updateLatestGcsBulletin = useCallback((updater) => {
    setGcsBulletins((prev) => {
      const fallbackBulletins = devSeeds?.INITIAL_GCS_BULLETINS || [];
      const list = Array.isArray(prev) && prev.length > 0 ? [...prev] : [...fallbackBulletins];
      const latest = { ...list[0] };
      const updated = typeof updater === 'function' ? updater(latest) : { ...latest, ...updater };
      updated.updated_at = new Date().toISOString();
      list[0] = updated;
      return list;
    });
  }, [setGcsBulletins, devSeeds]);

  // Helper Cập nhật Ma trận Cước Kho - Trạm
  const updateDepotFreight = useCallback((depotId, updates) => {
    let nextMatrixSnapshot = null;
    setSystemConfig((prev) => {
      const prevCfg = prev || INITIAL_SYSTEM_CONFIG;
      const matrix = Array.isArray(prevCfg.depotFreightMatrix) && prevCfg.depotFreightMatrix.length > 0
        ? prevCfg.depotFreightMatrix
        : INITIAL_DEPOT_FREIGHT_MATRIX;
      const nextMatrix = matrix.map((d) => (d.id === depotId || d.depot_code === depotId ? { ...d, ...updates } : d));
      nextMatrixSnapshot = nextMatrix;
      return {
        ...prevCfg,
        depotFreightMatrix: nextMatrix,
      };
    });
    if (isSupabaseMode() && userProfile?.company_id && nextMatrixSnapshot) {
      patchSystemConfigExtraRemote({
        companyId: userProfile.company_id,
        patch: { depotFreightMatrix: nextMatrixSnapshot },
        userId: userProfile?.id || null,
      }).catch(() => {});
    }
  }, [setSystemConfig, userProfile?.company_id, userProfile?.id]);

  // Helper Lưu What-If delta P dự báo
  const saveWhatIfDeltaP = useCallback((fuelKey, deltaVal) => {
    setMarketIntelCache((prev) => {
      const base = prev || devSeeds?.INITIAL_MARKET_INTEL_CACHE || EMPTY_MARKET_CACHE;
      return {
        ...base,
        whatIfDeltaP: {
          ...(base.whatIfDeltaP || {}),
          [fuelKey]: Number(deltaVal || 0),
        },
      };
    });
  }, []);

  // Helper Đổi chế độ Cước (Ngày thường vs Giờ cao điểm)
  const setMarketFreightMode = useCallback((mode) => {
    setMarketIntelCache((prev) => {
      const base = prev || devSeeds?.INITIAL_MARKET_INTEL_CACHE || EMPTY_MARKET_CACHE;
      return {
        ...base,
        freightMode: mode === 'PEAK' ? 'PEAK' : 'NORMAL',
      };
    });
  }, []);

  // Helper Cập nhật Market Intel Realtime (CHỈ cập nhật WORLD_MACRO_TICKERS, tuyệt đối không chạm GCS_MARKET_STATE)
  const fetchMarketIntelRealtime = useCallback(async ({ forceRefresh = false } = {}) => {
    const { state, result } = await fetchLiveMarketIntelAndSync({
      forceRefresh,
      currentState: marketIntelCacheRef.current,
      fallbackSeed: devSeeds?.INITIAL_MARKET_INTEL_CACHE,
      isHydrated: isMarketSnapshotsHydratedRef.current,
      userProfile,
    });
    marketIntelCacheRef.current = state;
    setMarketIntelCache(state);
    if (!isSupabaseMode()) safeSetItem('marketIntelCache', state);
    return result;
  }, [devSeeds, userProfile]);

  // saveEncryptedVault, resetAccountantVault, logVaultAudit, runOfficeCostAllocation được ủy quyền qua createAdminComplianceActions (adminComplianceService.js)

  // Helper Hủy bút toán thủ công có Audit Log
  const cancelManualJournalEntry = (entryId, reason = 'Hủy bút toán sai lệch') => {
    const entry = manualJournalEntries.find((e) => e.id === entryId);
    if (!entry) return false;

    setManualJournalEntries((prev) => prev.filter((e) => e.id !== entryId));

    logAuditEvent({
      action: 'CANCEL_JOURNAL_ENTRY',
      action_name: 'Hủy bút toán sổ cái',
      module: 'GeneralAccounting',
      module_name: 'Sổ Cái Kế Toán Tổng Hợp',
      target_id: entry.voucher_no,
      target_name: entry.description,
      old_value: entry,
      new_value: { status: 'CANCELLED', deleted_at: new Date().toISOString() },
      note: reason,
    });
    return true;
  };

  // Helper Đảo bút toán thủ công có Audit Log (đồng bộ Supabase)
  const reverseManualJournalEntry = async (entryId, reason = 'Đảo bút toán định khoản') => {
    const entry = manualJournalEntries.find((e) => e.id === entryId);
    if (!entry) return null;

    const reverseEntry = {
      ...entry,
      id: `je-rev-${Date.now()}`,
      voucher_no: `DAO-${entry.voucher_no}`,
      entry_date: getTodayVN(),
      description: `[BÚT TOÁN ĐẢO] ${entry.description}`,
      debit_account: entry.credit_account,
      credit_account: entry.debit_account,
      amount: entry.amount,
      is_auto: false,
    };

    if (isSupabaseMode()) {
      const glRes = await postPeriodOrAdjustmentVoucherRemote({
        voucherType: 'NVK',
        voucherDate: reverseEntry.entry_date,
        description: reverseEntry.description,
        stationId: entry.station_id || entry.station_code || null,
        partnerName: entry.partner_name || '',
        isAuto: false,
        sourceModule: 'REVERSAL',
        sourceRefId: entry.id,
        idempotencyKey: `rev-je:${entry.id}`,
        stations,
        partners,
        b2bCustomers: rawCustomers,
        lines: [{
          debit_account: reverseEntry.debit_account,
          credit_account: reverseEntry.credit_account,
          amount: reverseEntry.amount,
          description: reverseEntry.description,
          station_code: entry.station_code,
          partner_name: entry.partner_name,
        }],
      });
      if (glRes?.error) return null;
      await refreshAccountingPeriod({ silent: true });
    } else {
      setManualJournalEntries((prev) => [reverseEntry, ...prev]);
    }

    logAuditEvent({
      action: 'REVERSE_JOURNAL_ENTRY',
      action_name: 'Đảo bút toán định khoản sổ cái',
      module: 'GeneralAccounting',
      module_name: 'Sổ Cái Kế Toán Tổng Hợp',
      target_id: entry.voucher_no,
      target_name: `Đảo sang ${reverseEntry.voucher_no}`,
      old_value: { debit: entry.debit_account, credit: entry.credit_account, amount: entry.amount },
      new_value: { debit: reverseEntry.debit_account, credit: reverseEntry.credit_account, amount: reverseEntry.amount },
      note: reason,
    });
    return reverseEntry;
  };

  // updateAccountingLockDate được ủy quyền qua createAccountingBccActions (bccSettlementService.js)

  // Helper Cập nhật số liệu ca bán hàng có Audit Log (đồng bộ Supabase)
  const updateShiftLog = async (shiftId, updatedFields, reason = 'Hiệu chỉnh số liệu chốt ca') => {
    const existingShift = shiftLogs.find((s) => s.id === shiftId);
    if (!existingShift) return null;

    const merged = { ...existingShift, ...updatedFields };
    const recalculated = computeShiftMetrics(merged, currentRetailPrices);

    if (isSupabaseMode()) {
      const dbRes = await updateShiftLogRemote({ shiftId, recalculated });
      if (dbRes?.error) return null;
    }

    setShiftLogs((prev) => prev.map((s) => (s.id === shiftId ? recalculated : s)));

    logAuditEvent({
      action: 'UPDATE_SHIFT',
      action_name: 'Hiệu chỉnh số liệu chốt ca & cột bơm',
      module: 'ShiftLogs',
      module_name: 'Chốt ca & Két sắt M16',
      target_id: `CA-${recalculated.station_code}-${recalculated.shift_date}`,
      target_name: `${recalculated.station_name} - Ca ${recalculated.shift_type}`,
      old_value: {
        opening_cash: existingShift.opening_cash_balance,
        egas_revenue: existingShift.egas_revenue,
        cash_handed: existingShift.cash_handed_over,
        bank_deposited: existingShift.bank_deposited,
      },
      new_value: {
        opening_cash: recalculated.opening_cash_balance,
        egas_revenue: recalculated.egas_revenue,
        cash_handed: recalculated.cash_handed_over,
        bank_deposited: recalculated.bank_deposited,
      },
      note: reason,
    });

    return recalculated;
  };

  // =========================================================================
  // Cơ chế Khóa trạng thái chứng từ (Document Locking) & Mở khóa sửa
  // =========================================================================
  const unlockDocument = (collectionName, docId, reason, currentUser) => {
    const user = currentUser || userProfile || {};
    const role = user.role_code;
    if (role !== 'DIRECTOR' && role !== 'ACCOUNTANT') {
      return { success: false, message: 'Chỉ Giám Đốc hoặc Kế Toán Trưởng mới có quyền mở khóa chứng từ.' };
    }
    const cleanReason = (reason || '').trim();
    if (cleanReason.length < 5) {
      return { success: false, message: 'Lý do mở khóa phải có ít nhất 5 ký tự.' };
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const unlockedBy = user.full_name || user.email || 'Kế toán trưởng';

    let targetDocCode = '';
    let targetDocName = '';
    let oldAmount = 0;
    let moduleKey = 'GeneralAccounting';
    let moduleName = 'Sổ Cái Kế Toán';

    const col = (collectionName || '').toLowerCase();

    if (col === 'shifts' || col === 'shiftlogs') {
      const shift = shiftLogs.find((s) => s.id === docId || String(s.id) === String(docId));
      if (!shift) return { success: false, message: 'Không tìm thấy ca chốt cần mở khóa.' };
      targetDocCode = `CA-${shift.station_code}-${shift.id}`;
      targetDocName = `Chốt ca ${shift.station_name} ngày ${shift.shift_date}`;
      oldAmount = Number(shift.total_cash_and_bank || shift.bank_deposited || shift.egas_revenue || 0);
      moduleKey = 'ShiftLogs';
      moduleName = 'Chốt ca & Két sắt M16';

      setShiftLogs((prev) =>
        prev.map((s) =>
          s.id === docId || String(s.id) === String(docId)
            ? {
                ...s,
                doc_status: 'DRAFT',
                bank_deposit_status: s.bank_deposit_status === 'CONFIRMED' ? 'PENDING_BANK_CONFIRM' : s.bank_deposit_status,
                last_unlocked_by: unlockedBy,
                last_unlocked_at: nowIso,
                last_unlock_reason: cleanReason,
              }
            : s
        )
      );
    } else if (col === 'requests' || col === 'allrequests') {
      const req = requests.find((r) => r.id === docId || String(r.id) === String(docId));
      if (!req) return { success: false, message: 'Không tìm thấy phiếu đề nghị cần mở khóa.' };
      targetDocCode = req.request_code || `#REQ-${req.id}`;
      targetDocName = req.title || 'Đề nghị thanh toán';
      oldAmount = Number(req.amount || 0);
      moduleKey = 'Requests';
      moduleName = 'Trình ký & Phê duyệt';

      setRequests((prev) =>
        prev.map((r) =>
          r.id === docId || String(r.id) === String(docId)
            ? {
                ...r,
                doc_status: 'DRAFT',
                status: 'PENDING',
                last_unlocked_by: unlockedBy,
                last_unlocked_at: nowIso,
                last_unlock_reason: cleanReason,
              }
            : r
        )
      );
    } else if (col === 'manual_journals' || col === 'journalentries' || col === 'journals') {
      const entry = manualJournalEntries.find((e) => e.id === docId || String(e.id) === String(docId));
      if (!entry) return { success: false, message: 'Không tìm thấy bút toán sổ cái cần mở khóa.' };
      targetDocCode = entry.voucher_no || String(entry.id);
      targetDocName = entry.description || 'Bút toán thủ công';
      oldAmount = Number(entry.amount || 0);
      moduleKey = 'GeneralAccounting';
      moduleName = 'Sổ Cái Kế Toán';

      setManualJournalEntries((prev) =>
        prev.map((e) =>
          e.id === docId || String(e.id) === String(docId)
            ? {
                ...e,
                doc_status: 'DRAFT',
                last_unlocked_by: unlockedBy,
                last_unlocked_at: nowIso,
                last_unlock_reason: cleanReason,
              }
            : e
        )
      );
    } else {
      return { success: false, message: `Phân hệ chứng từ "${collectionName}" không hợp lệ.` };
    }

    // Đẩy bản ghi chi tiết vào auditLogs
    logAuditEvent({
      action: 'UNLOCK_DOCUMENT',
      action_name: 'Mở khóa sửa chứng từ',
      module: moduleKey,
      module_name: moduleName,
      target_id: String(docId),
      target_name: `${targetDocCode} - ${targetDocName}`,
      old_value: {
        status: 'POSTED',
        amount: oldAmount,
      },
      new_value: {
        status: 'DRAFT',
        unlocked_by: unlockedBy,
        unlocked_at: nowIso,
        reason: cleanReason,
      },
      note: `Mở khóa chứng từ ${targetDocCode} (${targetDocName}). Lý do: ${cleanReason}. Snapshot số tiền cũ: ${oldAmount.toLocaleString('vi-VN')} ₫`,
      user,
    });

    return {
      success: true,
      message: `Đã mở khóa chứng từ ${targetDocCode} thành công. Chứng từ đã chuyển về trạng thái Bản Nháp (DRAFT).`,
    };
  };

  const lockDocument = (collectionName, docId, currentUser) => {
    const user = currentUser || userProfile || {};
    const nowIso = new Date().toISOString();
    const lockedBy = user.full_name || 'Kế toán viên';
    const col = (collectionName || '').toLowerCase();

    if (col === 'shifts' || col === 'shiftlogs') {
      setShiftLogs((prev) =>
        prev.map((s) => (s.id === docId || String(s.id) === String(docId) ? { ...s, doc_status: 'POSTED', last_locked_by: lockedBy, last_locked_at: nowIso } : s))
      );
    } else if (col === 'requests' || col === 'allrequests') {
      setRequests((prev) =>
        prev.map((r) => (r.id === docId || String(r.id) === String(docId) ? { ...r, doc_status: 'POSTED', status: 'APPROVED', last_locked_by: lockedBy, last_locked_at: nowIso } : r))
      );
    } else if (col === 'manual_journals' || col === 'journalentries' || col === 'journals') {
      setManualJournalEntries((prev) =>
        prev.map((e) => (e.id === docId || String(e.id) === String(docId) ? { ...e, doc_status: 'POSTED', last_locked_by: lockedBy, last_locked_at: nowIso } : e))
      );
    }
    return { success: true };
  };

  const issueSequentialVoucher = (voucherType, payload) => {
    const nextSeq = Number(voucherCounters[voucherType] || 0) + 1;
    const seq4 = String(nextSeq).padStart(4, '0');
    const seq3 = String(nextSeq).padStart(3, '0');
    const seq2 = String(nextSeq).padStart(2, '0');

    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yy = String(now.getFullYear()).slice(-2);
    const yyyy = now.getFullYear();

    let formattedNumber = `${voucherType}-${yy}${mm}-${seq4}`;
    if (voucherType === 'DDH') {
      formattedNumber = `${dd}${mm}-${yyyy}/HĐĐL/HS-${seq3}`;
    } else if (voucherType === 'BBBG') {
      formattedNumber = `${seq2}/${yyyy}/BBBG-VC`;
    } else if (voucherType === 'CKBM') {
      formattedNumber = `${seq2}/${yyyy}/CKBM`;
    } else if (voucherType === 'BBGC') {
      formattedNumber = `BBGC-${payload.station_code || 'CH01'}-${yy}${mm}-${seq4}`;
    } else if (voucherType === 'BBDCCN') {
      formattedNumber = `BBDCCN-${yyyy}${mm}-${seq3}`;
    }

    setVoucherCounters((prev) => ({
      ...prev,
      [voucherType]: nextSeq,
    }));

    const record = {
      id: Date.now(),
      voucherType,
      voucherNumber: formattedNumber,
      sequenceNo: nextSeq,
      createdAt: new Date().toLocaleString('vi-VN'),
      createdBy: userProfile?.full_name,
      data: payload,
    };

    setIssuedVouchers((prev) => [record, ...prev]);
    return record;
  };

  const [priceClockTick, setPriceClockTick] = useState(0);

  const {
    effective: effectivePriceAdjustment,
    pending: pendingPriceAdjustment,
    nextWakeDelayMs: priceNextWakeDelayMs,
  } = useMemo(
    () => resolveEffectiveAndPendingAdjustments(priceAdjustments, Date.now()),
    [priceAdjustments, priceClockTick]
  );

  useEffect(() => {
    if (!priceNextWakeDelayMs) return undefined;
    const timer = setTimeout(() => {
      setPriceClockTick((t) => t + 1);
    }, priceNextWakeDelayMs);
    return () => clearTimeout(timer);
  }, [priceNextWakeDelayMs, pendingPriceAdjustment?.id]);

  const currentRetailPrices = useMemo(
    () =>
      buildRetailPriceMap({
        effectiveAdjustment: effectivePriceAdjustment,
        legacyPriceUpdates: priceUpdates,
        fuelCategories: systemConfig?.fuelCategories,
        fallbackCategories: INITIAL_SYSTEM_CONFIG.fuelCategories,
      }),
    [effectivePriceAdjustment, priceUpdates, systemConfig?.fuelCategories]
  );

  const getStationRetailPrice = useCallback(
    (fuelType, stationIdOrCode) =>
      resolveStationRetailPrice({
        fuelType,
        stationIdOrCode,
        retailPrices: currentRetailPrices,
        stations,
        configStations: systemConfig?.stations,
      }),
    [currentRetailPrices, stations, systemConfig?.stations]
  );

  const getStationRetailPrices = useCallback(
    (stationIdOrCode) => ({
      RON95_III: getStationRetailPrice('RON95_III', stationIdOrCode),
      RON95_V: getStationRetailPrice('RON95_V', stationIdOrCode),
      E5_RON92: getStationRetailPrice('E5_RON92', stationIdOrCode),
      DO_005S: getStationRetailPrice('DO_005S', stationIdOrCode),
      DO_0001S: getStationRetailPrice('DO_0001S', stationIdOrCode),
    }),
    [getStationRetailPrice]
  );

  const getRetailPriceAt = useCallback(
    (fuelType, stationIdOrCode, targetTimestamp = Date.now()) =>
      getRetailPriceAtFromList({
        priceAdjustments,
        legacyPriceUpdates: priceUpdates,
        fuelCategories: systemConfig?.fuelCategories,
        fallbackCategories: INITIAL_SYSTEM_CONFIG.fuelCategories,
        stations,
        configStations: systemConfig?.stations,
        fuelType,
        stationIdOrCode,
        targetTimestamp,
      }),
    [priceAdjustments, priceUpdates, systemConfig?.fuelCategories, stations, systemConfig?.stations]
  );

  const addTankDeliveryRef = useRef(null);

  const creditCustomers = useMemo(() => {
    const hasRetail = rawCustomers.some((c) => c.customer_code === 'KH-LE' || c.is_retail_pool);
    const baseList = hasRetail ? rawCustomers : [SYSTEM_RETAIL_CUSTOMER, ...rawCustomers];
    const openPartners = Array.isArray(openingBalances?.partners) ? openingBalances.partners : [];
    const cleanTax = (v) => String(v || '').trim().replace(/[\s.-]+/g, '').toUpperCase();
    const cleanName = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();

    const enrichedList =
      openPartners.length === 0
        ? baseList
        : baseList.map((cust) => {
            if (!cust || cust.is_retail_pool || cust.customer_code === 'KH-LE') return cust;
            const cTax = cleanTax(cust.tax_code);
            const cCode = String(cust.customer_code || '').trim().toUpperCase();
            const cName = cleanName(cust.company_name);
            const matchedRows = openPartners.filter((row) => {
              if (!row) return false;
              const pType = String(row.partner_type || row.role || '').trim().toUpperCase();
              const acc = String(row.account_code || '').trim();
              if (pType === 'SUPPLIER' || acc.startsWith('331')) return false;
              const rTax = cleanTax(row.tax_code);
              if (cTax.length >= 9 && rTax.length >= 9 && rTax === cTax) return true;
              const rCode = String(row.partner_code || row.partner_id || '').trim().toUpperCase();
              if (cCode && rCode && rCode === cCode) return true;
              const rName = cleanName(row.partner_name || row.name);
              if (cName && rName && rName === cName) return true;
              return false;
            });
            if (matchedRows.length === 0) return cust;
            const obNet131 = matchedRows.reduce(
              (s, row) => s + Number(row.opening_debit ?? 0) - Number(row.opening_credit ?? 0),
              0
            );
            return {
              ...cust,
              opening_debt: Number(cust.opening_debt || 0) !== 0 ? Number(cust.opening_debt) : obNet131,
            };
          });

    return recalculateCustomersWithTransactions(enrichedList, creditTransactions);
  }, [rawCustomers, creditTransactions, openingBalances]);

  const allJournalEntries = useMemo(() => {
    const entries = [];

    shiftLogs.forEach((sh) => {
      const stSuffix = (sh.station_code || `CH0${sh.station_id || 1}`).replace('HSP-', '');
      const cashAccCode = `1111-${stSuffix}`;
      const qrCollected = Number(sh.qr_transfer_collected ?? sh.customer_bank_transfer ?? 0);
      const posCollected = Number(sh.pos_card_collected || 0);
      const creditAmt = Number(sh.credit_sales_amount || 0);
      const cashRetail = Math.max(
        0,
        Number(sh.egas_revenue || 0) - creditAmt - qrCollected - posCollected
      );
      const vatPolicy = resolveRetailFuelVatPolicy(sh.shift_date, safeSystemConfig?.accountingTax);
      const pushRetailRevenueEntries = ({ idPrefix, voucherNo, debitAcc, grossAmt, descBase, partnerId = null, partnerName = '' }) => {
        const split = splitGrossAmountForVat(grossAmt, vatPolicy);
        if (split.gross <= 0) return;
        entries.push({
          id: idPrefix,
          entry_date: sh.shift_date,
          voucher_no: voucherNo,
          source_module: 'Chốt ca & Két sắt',
          station_code: sh.station_code,
          description: `${descBase} [Thuế GTGT: ${vatPolicy.label}]`,
          debit_account: debitAcc,
          credit_account: '5111',
          amount: split.preTax,
          partner_id: partnerId,
          partner_name: partnerName,
          is_tax_valid: true,
          rounding_diff: 0,
          is_auto: true,
        });
        if (!split.isKkknt && split.vatAmount > 0) {
          entries.push({
            id: `${idPrefix}-vat`,
            entry_date: sh.shift_date,
            voucher_no: voucherNo,
            source_module: 'Chốt ca & Két sắt',
            station_code: sh.station_code,
            description: `Thuế GTGT đầu ra (${split.vatRate}%) — ${descBase}`,
            debit_account: debitAcc,
            credit_account: '33311',
            amount: split.vatAmount,
            partner_id: partnerId,
            partner_name: partnerName,
            is_tax_valid: true,
            rounding_diff: 0,
            is_auto: true,
          });
        }
      };

      if (cashRetail > 0) {
        pushRetailRevenueEntries({
          idPrefix: `je-sh-cash-${sh.id}`,
          voucherNo: `BH-${sh.station_code}-${sh.id}`,
          debitAcc: cashAccCode,
          grossAmt: cashRetail,
          descBase: `Doanh thu bán lẻ xăng dầu & nhớt thu tiền mặt (${sh.seller_name})`,
        });
      }
      if (qrCollected > 0) {
        const matchedStationObj = (stations || []).find((st) => st.station_code === sh.station_code || sameStationId(st.id, sh.station_id));
        const qrBankAcc = sh.qr_bank_account || matchedStationObj?.default_qr_bank_account || '1121.ACB';
        pushRetailRevenueEntries({
          idPrefix: `je-sh-qr-${sh.id}`,
          voucherNo: `CK-${sh.station_code}-${sh.id}`,
          debitAcc: qrBankAcc,
          grossAmt: qrCollected,
          descBase: `Khách mua lẻ quét mã QR chuyển khoản thẳng về TK Công ty`,
          partnerName: 'Khách hàng quét mã QR',
        });
      }
      if (posCollected > 0) {
        pushRetailRevenueEntries({
          idPrefix: `je-sh-pos-${sh.id}`,
          voucherNo: `POS-${sh.station_code}-${sh.id}`,
          debitAcc: '131-POS',
          grossAmt: posCollected,
          descBase: `Doanh thu quẹt thẻ máy POS tại trạm ${sh.station_code} chờ NH báo có`,
          partnerId: 'POS-BANK',
          partnerName: 'Thanh toán thẻ POS',
        });
      }
      if (creditAmt > 0) {
        const b2bMode = safeSystemConfig?.accountingTax?.b2b_posting_mode || 'MINVOICE_PRIMARY';
        // Chống trùng doanh thu B2B: Khi MINVOICE_PRIMARY, HĐĐT M-Invoice ghi nhận Nợ 131 / Có 5111, ca chốt không tự sinh trùng bút toán
        if (b2bMode !== 'MINVOICE_PRIMARY') {
          pushRetailRevenueEntries({
            idPrefix: `je-sh-cr-${sh.id}`,
            voucherNo: `CN-${sh.station_code}-${sh.id}`,
            debitAcc: '131',
            grossAmt: creditAmt,
            descBase: `Doanh thu bán chịu khách hàng hợp đồng B2B trong ca`,
            partnerId: 'KH-B2B',
            partnerName: 'Khách hàng Hợp đồng B2B',
          });
        }
      }
      if (Number(sh.bank_deposited || 0) > 0 && sh.bank_deposit_status === 'CONFIRMED') {
        // Chỉ sinh bút toán tự động nếu chưa có bút toán Xác nhận / Đối khớp sao kê từ manualJournalEntries (tránh ghi trùng 2 lần)
        const depAmt = Math.round(Number(sh.bank_deposited || 0));
        const hasManualDeposit = (manualJournalEntries || []).some(
          (mj) =>
            (mj.shift_id && String(mj.shift_id) === String(sh.id)) ||
            (mj.source_ref_id && String(mj.source_ref_id) === String(sh.id)) ||
            ((mj.source_module === 'BANK_RECONCILE' || mj.source_module === 'Xác nhận Báo Có Ngân Hàng') &&
              (mj.credit_account === cashAccCode || mj.credit_account === '1111') &&
              Math.abs(Number(mj.amount || 0) - depAmt) <= 1000)
        );
        if (!hasManualDeposit) {
          entries.push({ id: `je-sh-dep-${sh.id}`, entry_date: sh.shift_date, voucher_no: `NTM-${sh.station_code}-${sh.id}`, source_module: 'Sổ Quỹ M16', station_code: sh.station_code, description: `Nộp tiền mặt bán hàng từ trạm ${sh.station_code} vào TK Tiền gửi không kỳ hạn`, debit_account: sh.target_bank_account || '1121.ACB', credit_account: cashAccCode, amount: depAmt, partner_id: null, partner_name: '', is_tax_valid: true, rounding_diff: 0, is_auto: true });
        }
      }
    });

    inventoryBatches.forEach((b) => {
      entries.push({ id: `je-batch-${b.id}`, entry_date: b.import_date, voucher_no: b.batch_code, source_module: 'Canh giá & Nhập bồn', station_code: b.station_code, description: `Nhập kho ${Number(b.volume_liters).toLocaleString('vi-VN')}L ${b.fuel_type} từ ${b.supplier_name}`, debit_account: '1561', credit_account: '331', amount: Number(b.total_cost_amount || 0), partner_id: b.supplier_name, partner_name: b.supplier_name, is_tax_valid: true, rounding_diff: 0, is_auto: true });
    });

    xmlInputInvoices
      .filter((inv) => inv.id > 2)
      .forEach((inv) => {
        if (Number(inv.pre_tax_amount || 0) > 0) {
          entries.push({ id: `je-xml-pre-${inv.id}`, entry_date: inv.invoice_date, voucher_no: `HD-${inv.invoice_number}`, source_module: 'Hóa đơn XML Đầu vào', station_code: inv.station_code || 'VP', description: `HĐĐT ${inv.invoice_symbol}/${inv.invoice_number} - ${inv.seller_name}`, debit_account: inv.target_account || '1561', credit_account: '331', amount: Number(inv.pre_tax_amount), partner_id: inv.seller_tax_code || inv.seller_name, partner_name: inv.seller_name, is_tax_valid: true, rounding_diff: 0, is_auto: true });
        }
        if (Number(inv.vat_amount || 0) > 0) {
          entries.push({ id: `je-xml-vat-${inv.id}`, entry_date: inv.invoice_date, voucher_no: `HD-${inv.invoice_number}`, source_module: 'Hóa đơn XML Đầu vào', station_code: inv.station_code || 'VP', description: `Thuế GTGT được khấu trừ HĐĐT ${inv.invoice_number}`, debit_account: '1331', credit_account: '331', amount: Number(inv.vat_amount), partner_id: inv.seller_tax_code || inv.seller_name, partner_name: inv.seller_name, is_tax_valid: true, rounding_diff: 0, is_auto: true });
        }
      });

    creditTransactions
      .filter((tx) => tx.tx_type === 'PAYMENT')
      .forEach((tx) => {
        const isAtStation = tx.station_code && tx.station_code !== 'Văn Phòng';
        entries.push({ id: `je-pay-${tx.id}`, entry_date: tx.tx_date, voucher_no: tx.voucher_code, source_module: 'Công nợ & Hạn mức', station_code: tx.station_code || 'VP', description: `Thu hồi công nợ của ${tx.company_name}`, debit_account: isAtStation ? '1111' : '1121', credit_account: '131', amount: Number(tx.amount || 0), partner_id: tx.customer_id || tx.customer_code, partner_name: tx.company_name, is_tax_valid: true, rounding_diff: Number(tx.rounding_diff || 0), is_auto: true });
      });

    requests
      .filter((r) => r.status === 'APPROVED' && !r.disbursed_voucher_no)
      .forEach((r) => {
        const reqDate = (r.created_at || '2026-11-12').slice(0, 10);
        const isAdvance = r.request_type === 'ADVANCE';
        const isSupplierPay = r.title.toLowerCase().includes('thanh toán nhập');
        const isPayrollPay = r.title.toLowerCase().includes('thanh toán lương');
        const isTaxValid = r.is_tax_valid !== undefined ? Boolean(r.is_tax_valid) : true;
        let debitAcc = isAdvance ? '141' : isPayrollPay ? '334' : isSupplierPay ? '331' : r.station_id ? '641' : '642';
        if (!isTaxValid && !isAdvance && !isPayrollPay && !isSupplierPay) {
          debitAcc = '6428';
        }
        entries.push({
          id: `je-req-${r.id}`,
          entry_date: reqDate,
          voucher_no: r.request_code,
          source_module: 'Trình ký & Phê duyệt',
          station_code: r.station_id ? `HSP-CH0${r.station_id}` : 'VP',
          description: `${r.title} (${r.beneficiary_info})${!isTaxValid ? ' [Chi phí nội bộ - Không HĐ GTGT]' : ''}`,
          debit_account: debitAcc,
          credit_account: isAdvance ? '1111' : '1121',
          amount: Number(r.amount || 0),
          partner_id: r.beneficiary_info || r.requester_name || null,
          partner_name: r.beneficiary_info || r.requester_name || '',
          is_tax_valid: isTaxValid,
          rounding_diff: 0,
          is_auto: true,
        });
      });

    advanceSettlements.forEach((st) => {
      const actual = Number(st.actual_spent_amount || 0);
      const vat = Number(st.vat_deductible || 0);
      const adv = Number(st.advance_amount || 0);
      const netExpense = Math.max(0, actual - vat);
      if (netExpense > 0) entries.push({ id: `je-qtt-exp-${st.id}`, entry_date: st.settlement_date, voucher_no: st.settlement_code, source_module: 'Quyết toán Tạm ứng', station_code: st.station_code, description: `Quyết toán chi phí tạm ứng của ${st.employee_name}`, debit_account: st.expense_account || '641', credit_account: '141', amount: netExpense, partner_id: st.employee_name, partner_name: st.employee_name, is_tax_valid: true, rounding_diff: 0, is_auto: true });
      if (vat > 0) entries.push({ id: `je-qtt-vat-${st.id}`, entry_date: st.settlement_date, voucher_no: st.settlement_code, source_module: 'Quyết toán Tạm ứng', station_code: st.station_code, description: `Thuế GTGT khấu trừ quyết toán tạm ứng ${st.settlement_code}`, debit_account: '1331', credit_account: '141', amount: vat, partner_id: st.employee_name, partner_name: st.employee_name, is_tax_valid: true, rounding_diff: 0, is_auto: true });
      if (adv > actual) entries.push({ id: `je-qtt-ref-${st.id}`, entry_date: st.settlement_date, voucher_no: `PT-${st.settlement_code}`, source_module: 'Quyết toán Tạm ứng', station_code: st.station_code, description: `Thu hoàn quỹ tiền mặt tạm ứng thừa của ${st.employee_name}`, debit_account: '1111', credit_account: '141', amount: adv - actual, partner_id: st.employee_name, partner_name: st.employee_name, is_tax_valid: true, rounding_diff: 0, is_auto: true });
      else if (actual > adv) entries.push({ id: `je-qtt-add-${st.id}`, entry_date: st.settlement_date, voucher_no: `PC-${st.settlement_code}`, source_module: 'Quyết toán Tạm ứng', station_code: st.station_code, description: `Chi bổ sung tiền tạm ứng thiếu cho ${st.employee_name}`, debit_account: '141', credit_account: '1111', amount: actual - adv, partner_id: st.employee_name, partner_name: st.employee_name, is_tax_valid: true, rounding_diff: 0, is_auto: true });
    });

    supplierPayments.forEach((sp) => {
      entries.push({ id: `je-sp-${sp.id}`, entry_date: sp.payment_date, voucher_no: sp.payment_code, source_module: 'Công nợ Đầu mối', station_code: 'VP', description: `Thanh toán tiền hàng cho ${sp.supplier_name}`, debit_account: '331', credit_account: '1121', amount: Number(sp.amount || 0), partner_id: sp.supplier_name, partner_name: sp.supplier_name, is_tax_valid: true, rounding_diff: 0, is_auto: true });
    });

    manualJournalEntries.forEach((mj) => {
      entries.push({
        ...mj,
        partner_id: mj.partner_id || null,
        partner_name: mj.partner_name || '',
        is_tax_valid: mj.is_tax_valid !== undefined ? Boolean(mj.is_tax_valid) : true,
        rounding_diff: Number(mj.rounding_diff || 0),
        is_auto: mj.is_auto !== undefined ? mj.is_auto : false,
        source_module: mj.source_module || 'MANUAL',
        source_ref_id: mj.source_ref_id || mj.id,
        reversed_by_voucher_no: mj.reversed_by_voucher_no || null,
      });
    });

    return entries
      .map((e) => ({
        partner_id: e.partner_id !== undefined ? e.partner_id : null,
        partner_name: e.partner_name || '',
        is_tax_valid: e.is_tax_valid !== undefined ? Boolean(e.is_tax_valid) : true,
        rounding_diff: Number(e.rounding_diff || 0),
        ...e,
        doc_status: e.doc_status || e.status || 'POSTED',
      }))
      .sort((a, b) => (b.entry_date || '').localeCompare(a.entry_date || ''));
  }, [shiftLogs, inventoryBatches, xmlInputInvoices, creditTransactions, requests, advanceSettlements, supplierPayments, manualJournalEntries]);

  const runWeightedAverageCogsAdjustment = async (periodMonth, user = null) => {
    const validMonth = validateRequiredMonthKey(periodMonth);
    if (!validMonth) {
      return { success: false, errorCode: 'MISSING_PERIOD_MONTH', message: 'Bắt buộc truyền kỳ tháng hợp lệ (YYYY-MM) khi điều chỉnh giá vốn BQGQ!' };
    }
    const activeUser = user || userProfile;
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(activeUser?.role_code)) {
      return { success: false, errorCode: 'FORBIDDEN_ROLE', message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền điều chỉnh giá vốn BQGQ!' };
    }
    const entryDate = getLastDayOfMonth(validMonth);
    if (isPeriodLocked(entryDate)) {
      return { success: false, errorCode: 'PERIOD_LOCKED', message: `Kỳ kế toán ${validMonth} đã khóa sổ — cấm điều chỉnh giá vốn!` };
    }

    const unified = computeMonthlyCOGSUnified({
      monthKey: validMonth,
      openingBalances,
      tankDeliveries,
      inventoryBatches,
      shiftLogs,
      internalSupplyLogs,
      tankLogs,
      purchaseInvoices,
      salesInvoices,
      itemsCatalog,
      xmlInputInvoices,
      systemConfig: safeSystemConfig,
    });
    if (!unified.success) return unified;

    const totalActualFuelCogs = unified.totalCommercialAmount;
    const ym = validMonth.replace('-', '');
    const mainCogsVoucher = `GV-BQGQ-${ym}`;
    const provisionalCogs = (Array.isArray(allJournalEntries) ? allJournalEntries : [])
      .filter(
        (e) =>
          (e.entry_date || '').startsWith(validMonth) &&
          !e.is_cancelled &&
          String(e.doc_status || 'POSTED').toUpperCase() === 'POSTED' &&
          (e.voucher_no === mainCogsVoucher || String(e.voucher_no || '').startsWith(`GV-BQGQ-ADJ-${ym}-`) || (e.debit_account === '632' && e.credit_account === '1561'))
      )
      .reduce((s, e) => {
        if (e.debit_account === '632') return s + Number(e.amount || 0);
        if (e.credit_account === '632') return s - Number(e.amount || 0);
        return s;
      }, 0);

    const diffCogs = totalActualFuelCogs - provisionalCogs;
    let adjVoucherNo = null;

    if (Math.abs(diffCogs) > 0) {
      adjVoucherNo = nextCogsAdjustmentVoucherNo(validMonth, allJournalEntries);
      const debitAcc = diffCogs > 0 ? '632' : '1561';
      const creditAcc = diffCogs > 0 ? '1561' : '632';
      const adjEntry = {
        id: `je-bqgq-adj-${validMonth}-${Date.now()}`,
        entry_date: entryDate,
        voucher_no: adjVoucherNo,
        source_module: 'Tính Giá Xuất Kho BQGQ (Điều chỉnh)',
        source_ref_id: adjVoucherNo,
        station_code: 'TOAN_CTY',
        description:
          diffCogs > 0
            ? `Điều chỉnh tăng giá vốn BQGQ cuối kỳ ${validMonth} (${adjVoucherNo})`
            : `Điều chỉnh giảm giá vốn BQGQ cuối kỳ ${validMonth} (${adjVoucherNo})`,
        debit_account: debitAcc,
        credit_account: creditAcc,
        amount: Math.abs(diffCogs),
        doc_status: 'POSTED',
        is_auto: true,
        created_by: activeUser?.name || activeUser?.full_name || 'Kế toán trưởng',
        created_at: new Date().toISOString(),
      };
      if (isSupabaseMode()) {
        const glRes = await postPeriodOrAdjustmentVoucherRemote({
          voucherType: 'NVK',
          voucherDate: entryDate,
          description: adjEntry.description,
          isAuto: true,
          sourceModule: 'COGS_WEIGHTED_AVG_ADJ',
          idempotencyKey: `cogs-adj:${validMonth}:${adjVoucherNo}`,
          stations,
          partners,
          lines: [{ debit_account: debitAcc, credit_account: creditAcc, amount: Math.abs(diffCogs), description: adjEntry.description }],
        });
        if (glRes?.error) {
          return { success: false, message: `Lỗi ghi bút toán điều chỉnh giá vốn BQGQ lên Supabase: ${glRes.error}` };
        }
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [adjEntry, ...(Array.isArray(prev) ? prev : [])]);
      }
      await saveVoucherToVault(
        {
          voucher_no: adjVoucherNo,
          voucher_type: 'NVK',
          voucher_date: entryDate,
          station_id: 'ALL',
          partner_name: 'Kho Xăng Dầu Toàn Công Ty',
          reason: adjEntry.description,
          debit_account: debitAcc,
          credit_account: creditAcc,
          amount: Math.abs(diffCogs),
          doc_status: 'POSTED',
          source_ref_id: adjVoucherNo,
        },
        activeUser
      );
    }
    return {
      success: true,
      voucherNo: adjVoucherNo,
      details: unified.fuelDetails,
      totalActualFuelCogs,
      provisionalCogs,
      diffCogs,
    };
  };

  const addOutputInvoice = async (payload) => {
    const newInv = {
      id: Date.now(),
      invoice_symbol: payload.invoice_symbol || '1C26THS',
      invoice_number: payload.invoice_number || `${String(12691 + outputInvoices.length).padStart(8, '0')}`,
      invoice_date: payload.invoice_date || getTodayVN(),
      customer_name: payload.customer_name || 'Khách lẻ từng lần bán (NĐ 70/2025)',
      tax_code: payload.tax_code || '-',
      station_code: payload.station_code || 'HSP-CH01',
      fuel_summary: payload.fuel_summary || 'Xăng dầu bán lẻ tại cột bơm',
      total_amount: Math.round(Number(payload.total_amount || 0)),
      vat_status: 'KKKNT (NQ 43/2026)',
      invoice_type: payload.invoice_type || 'POS_SINGLE',
    };
    const nextList = [newInv, ...(Array.isArray(outputInvoices) ? outputInvoices : [])];
    setOutputInvoices(nextList);
    if (isSupabaseMode() && userProfile?.company_id) {
      await patchSystemConfigExtraRemote({
        companyId: userProfile.company_id,
        patch: { output_invoices: nextList },
        userId: userProfile?.id || null,
      });
    }
    return newInv;
  };

  const importBankStatementBatch = async (parsedRows, bankName = '1121') => {
    const bankAccCode = String(bankName || '').trim().startsWith('112') ? String(bankName).trim() : '1121';
    const bankTag = String(bankAccCode).replace(/[^A-Za-z0-9]/g, '').slice(-6).toUpperCase() || '1121';
    const newEntries = [];
    const newIds = [];
    parsedRows.forEach((row, idx) => {
      const id = `je-bank-imp-${Date.now()}-${idx}`;
      newIds.push(id);
      const isInflow = Number(row.inflow || 0) > 0;
      const amt = isInflow ? Number(row.inflow) : Number(row.outflow || 0);
      if (amt <= 0) return;
      newEntries.push({
        id,
        entry_date: row.date || getTodayVN(),
        voucher_no: `SK-${bankTag}-${Date.now().toString().slice(-4)}-${idx + 1}`,
        source_module: `Sao kê ${bankName}`,
        station_code: 'VP',
        description: `[Sao kê ${bankName}] ${row.description}`,
        debit_account: isInflow ? bankAccCode : row.contra_account || '642',
        credit_account: isInflow ? row.contra_account || '515' : bankAccCode,
        amount: Math.round(amt),
        is_auto: false,
      });
    });
    if (newEntries.length > 0) {
      if (isSupabaseMode() && userProfile?.company_id) {
        const postRes = await postBankStatementEntriesRemote({
          entries: newEntries,
          bankAccount: bankAccCode,
          sourceModule: `Sao kê ${bankName}`,
          stations,
          partners,
          b2bCustomers: rawCustomers,
        });
        if (postRes.postedEntries.length > 0) {
          const postedIds = postRes.postedEntries.map((e) => e.id);
          const nextRecIds = [...new Set([...(Array.isArray(bankReconciledIds) ? bankReconciledIds : []), ...postedIds])];
          setBankReconciledIds(nextRecIds);
          await patchSystemConfigExtraRemote({
            companyId: userProfile.company_id,
            patch: { bank_reconciled_ids: nextRecIds },
            userId: userProfile?.id || null,
          });
          await refreshAccountingPeriod({ silent: true });
        }
        return postRes.postedEntries.length;
      } else {
        setManualJournalEntries((prev) => [...newEntries, ...prev]);
        setBankReconciledIds((prev) => [...new Set([...prev, ...newIds])]);
      }
    }
    return newEntries.length;
  };

  // updatePayrollEmployee, updateAttendanceCell, batchUpdateAttendance, lockAttendanceMonth, unlockAttendanceMonth,
  // runPayrollAccountingAndPayment, loadSamplePayrollPack được ủy quyền qua createHrPayrollActions (hrPayrollService.js)

  // addFixedAsset, updateFixedAsset, disposeFixedAsset, transferAssetStation, addPrepaidTool, updatePrepaidTool, disposePrepaidTool, runMonthlyDepreciationAndAllocation được ủy quyền qua createAccountingBccActions (bccSettlementService.js)

  const addBaremCalibrationPoint = (tankId, dipVal, litersVal) => {
    const dip = Number(dipVal);
    const liters = Number(litersVal);
    if (dip < 0 || liters < 0) return;
    setTankBaremTables((prev) =>
      prev.map((tb) => {
        if (tb.id !== tankId) return tb;
        const filtered = (tb.points || []).filter((p) => Number(p.dip) !== dip);
        const nextPoints = [...filtered, { dip, liters }].sort((a, b) => Number(a.dip) - Number(b.dip));
        return { ...tb, points: nextPoints };
      })
    );
  };

  const getTankBookBalance = (tankId, asOfDate) => {
    const computed = computeTankBookBalanceFromData({
      tankId,
      asOfDate,
      tanks: tankBaremTables,
      tankDeliveries,
      shiftLogs,
      openingBalances,
      tankLogs,
    });
    if (isSupabaseMode() && tankId) {
      const tankKeyStr = String(tankId).trim();
      const matchedTank = (Array.isArray(tankBaremTables) ? tankBaremTables : []).find(
        (b) => b && (String(b.id) === tankKeyStr || (b.tank_code && String(b.tank_code) === tankKeyStr))
      );
      if (matchedTank && matchedTank.current_book_liters !== undefined && matchedTank.current_book_liters !== null) {
        const officialBook = Number(Number(matchedTank.current_book_liters).toFixed(3));
        return {
          ...computed,
          bookBalance: officialBook,
          isNegativeBook: officialBook < 0,
          source: 'supabase_tank_book',
        };
      }
    }
    return computed;
  };

  const addXmlInputInvoice = async (payload) => {
    const newInv = {
      id: Date.now(),
      invoice_symbol: payload.invoice_symbol || '1C26TXX',
      invoice_number: payload.invoice_number || `${Math.floor(100000 + Math.random() * 900000)}`,
      invoice_date: payload.invoice_date || getTodayVN(),
      seller_name: payload.seller_name || 'Nhà cung cấp đầu vào',
      seller_tax_code: payload.seller_tax_code || '0300000000',
      item_description: payload.item_description || 'Hàng hóa, dịch vụ mua vào',
      pre_tax_amount: Math.round(Number(payload.pre_tax_amount || 0)),
      vat_rate: Number(payload.vat_rate || 0),
      vat_amount: Math.round(Number(payload.vat_amount || 0)),
      total_amount: Math.round(Number(payload.total_amount || 0)),
      target_account: payload.target_account || '1561',
      station_code: payload.station_code || 'HSP-CH01',
      xml_file_name: payload.xml_file_name || 'Hoa_don_dien_tu.xml',
      liters: Number(payload.liters || 0),
      unit_price: Number(payload.unit_price || 0),
      allocations: Array.isArray(payload.allocations) ? payload.allocations : [],
    };
    const nextList = [newInv, ...(Array.isArray(xmlInputInvoices) ? xmlInputInvoices : [])];
    setXmlInputInvoices(nextList);
    if (isSupabaseMode() && userProfile?.company_id) {
      await patchSystemConfigExtraRemote({
        companyId: userProfile.company_id,
        patch: { xml_input_invoices: nextList },
        userId: userProfile?.id || null,
      });
    }

    // Nếu có phân bổ về bồn chứa xăng dầu, tự động đẩy vào tankDeliveries
    if (Array.isArray(payload.allocations) && payload.allocations.length > 0) {
      const deliveryRows = payload.allocations.map((alloc) => ({
        invoice_no: newInv.invoice_number,
        invoice_date: newInv.invoice_date,
        supplier_name: newInv.seller_name,
        item_code: payload.fuel_type || payload.item_code || 'RON95_III',
        fuel_name: payload.fuel_name || newInv.item_description,
        station_id: alloc.station_id || 1,
        tank_id: alloc.tank_id,
        liters: Number(alloc.liters || 0),
        unit_price: Number(payload.unit_price || 0),
        amount: Number(alloc.liters || 0) * Number(payload.unit_price || 0),
      }));
      await addTankDelivery(deliveryRows);
    }

    return newInv;
  };

  const toggleMatchDebtVoucher = (txId) => {
    setMatchedDebtVouchers((prev) => {
      const next = prev.includes(txId) ? prev.filter((id) => id !== txId) : [...prev, txId];
      if (isSupabaseMode() && userProfile?.company_id) {
        patchSystemConfigExtraRemote({
          companyId: userProfile.company_id,
          patch: { matched_debt_vouchers: next },
          userId: userProfile.id,
        }).catch(() => {});
      }
      return next;
    });
  };

  const toggleBankReconcile = (journalId) => {
    setBankReconciledIds((prev) => {
      const next = prev.includes(journalId) ? prev.filter((id) => id !== journalId) : [...prev, journalId];
      if (isSupabaseMode() && userProfile?.company_id) {
        patchSystemConfigExtraRemote({
          companyId: userProfile.company_id,
          patch: { bank_reconciled_ids: next },
          userId: userProfile.id,
        }).catch(() => {});
      }
      return next;
    });
  };

  const updateOpeningBalance = (id, field, value) => {
    setOpeningBalances((prev) => {
      if (Array.isArray(prev)) {
        return prev.map((item) => (item.id === id ? { ...item, [field]: Number(value || 0) } : item));
      }
      const accounts = Array.isArray(prev?.accounts) ? prev.accounts : [];
      return {
        ...prev,
        accounts: accounts.map((item) =>
          item.id === id || item.account_code === id || item.accountCode === id
            ? { ...item, [field]: Number(value || 0) }
            : item
        ),
      };
    });
  };

  const updateOpeningBalancesPayload = async (newOpeningBalances, user) => {
    if (isSupabaseMode()) {
      const companyId = userProfile?.company_id || user?.company_id || null;
      const res = await patchSystemConfigExtraRemote({
        companyId,
        patch: { opening_balances: newOpeningBalances },
        userId: user?.id || userProfile?.id || null,
      });
      if (!res?.ok) {
        return { ok: false, error: res?.error || 'Không thể lưu Số dư Đầu kỳ lên Supabase Database.' };
      }
      setSystemConfig((prev) => ({
        ...(prev || {}),
        extra_config: {
          ...(prev?.extra_config || {}),
          opening_balances: newOpeningBalances,
        },
      }));
    }
    setRawOpeningBalances(newOpeningBalances);
    logAuditEvent({
      action: 'UPDATE_OPENING_BALANCES',
      action_name: 'Cập nhật Số dư Đầu kỳ TT99',
      module: 'GeneralAccounting',
      user_id: user?.id || userProfile?.id || 'DIRECTOR',
      user_name: user?.full_name || user?.name || userProfile?.full_name || 'Kế toán trưởng',
      user_role: user?.role_code || userProfile?.role_code || 'ACCOUNTANT',
      doc_id: `OB-${newOpeningBalances?.fiscalYear || 2026}`,
      doc_name: `Bảng số dư đầu kỳ năm ${newOpeningBalances?.fiscalYear || 2026}`,
      station_id: 'ALL',
      new_values: {
        totalAccounts: newOpeningBalances?.accounts?.length || 0,
        totalInventory: newOpeningBalances?.inventory?.length || 0,
        totalPartners: newOpeningBalances?.partners?.length || 0,
      },
    });
    return { ok: true };
  };

  const addManualJournalEntry = async (payload) => {
    const debitAcc = payload.debit_account;
    const creditAcc = payload.credit_account;
    const partnerId = payload.partner_id || payload.from_partner || null;
    const partnerCreditId = payload.partner_credit_id || payload.to_partner || payload.partner_id || null;

    // Guardrail: Chặn lưu bút toán trùng TK cùng đối tượng hoặc hạch toán công nợ 131/331 thiếu partner_id
    const validation = validateManualJournalEntry({
      debit_account: debitAcc,
      credit_account: creditAcc,
      partner_id: partnerId,
      partner_credit_id: partnerCreditId,
    });
    if (!validation.valid) {
      if (typeof window !== 'undefined' && window.alert) {
        window.alert(validation.error);
      }
      console.error(validation.error);
      return null;
    }

    const entryDate = payload.entry_date || getTodayVN();
    const amountVal = Math.round(Number(payload.amount || 0));

    if (isSupabaseMode() && !payload._skipRemoteRpc) {
      const rpcRes = await postManualVoucherBundleRemote({
        voucherType: payload.voucher_type || 'NVK',
        voucherDate: entryDate,
        description: payload.description || 'Chứng từ nghiệp vụ khác',
        stationId: payload.station_id || payload.station_code || null,
        partnerId,
        partnerName: payload.partner_name || '',
        isAuto: Boolean(payload.is_auto),
        sourceModule: payload.source_module || 'Chứng từ nghiệp vụ khác',
        sourceRefId: payload.source_ref_id || null,
        lines: [
          {
            description: payload.description || 'Chứng từ nghiệp vụ khác',
            debit_account: debitAcc,
            credit_account: creditAcc,
            amount: amountVal,
            station_id: payload.station_id || payload.station_code || null,
            partner_id: partnerId,
            partner_name: payload.partner_name || '',
            is_tax_valid: payload.is_tax_valid !== false,
            tax_non_deductible: Boolean(payload.tax_non_deductible),
          },
        ],
        stations,
        partners,
        b2bCustomers: rawCustomers,
      });
      if (rpcRes?.error) {
        console.error('[addManualJournalEntry] Supabase post_voucher_rpc error:', rpcRes.error);
        throw new Error(rpcRes.error);
      }
      const savedEntry = {
        id: payload.id || `je-rpc-${rpcRes?.data?.voucher_id || Date.now()}`,
        voucher_id: rpcRes?.data?.voucher_id || null,
        entry_date: entryDate,
        voucher_no: rpcRes?.data?.voucher_no || payload.voucher_no || `PKT-${Date.now().toString().slice(-6)}`,
        source_module: payload.source_module || 'Chứng từ nghiệp vụ khác',
        station_code: payload.station_code || 'VP',
        description: payload.description,
        debit_account: debitAcc,
        credit_account: creditAcc,
        partner_id: partnerId,
        partner_name: payload.partner_name || '',
        partner_credit_id: partnerCreditId,
        is_tax_valid: payload.is_tax_valid !== undefined ? Boolean(payload.is_tax_valid) : true,
        rounding_diff: Number(payload.rounding_diff || 0),
        amount: amountVal,
        doc_status: 'POSTED',
        source_ref_id: payload.source_ref_id || null,
        is_auto: false,
      };
      setManualJournalEntries((prev) => [savedEntry, ...(Array.isArray(prev) ? prev : [])]);
      refreshAccountingPeriod({ silent: true }).catch(() => {});
      return savedEntry;
    }

    const newEntry = {
      id: payload.id || `je-man-${Date.now()}`,
      entry_date: entryDate,
      voucher_no: payload.voucher_no || `PKT-2611-0${manualJournalEntries.length + 1}`,
      source_module: payload.source_module || 'Chứng từ nghiệp vụ khác',
      station_code: payload.station_code || 'VP',
      description: payload.description,
      debit_account: debitAcc,
      credit_account: creditAcc,
      partner_id: partnerId,
      partner_name: payload.partner_name || (partnerCreditId && partnerCreditId !== partnerId ? `${partnerId} -> ${partnerCreditId}` : ''),
      partner_credit_id: partnerCreditId,
      is_tax_valid: payload.is_tax_valid !== undefined ? Boolean(payload.is_tax_valid) : true,
      rounding_diff: Number(payload.rounding_diff || 0),
      amount: amountVal,
      debit_amount: payload.debit_amount !== undefined ? Math.round(Number(payload.debit_amount || 0)) : undefined,
      credit_amount: payload.credit_amount !== undefined ? Math.round(Number(payload.credit_amount || 0)) : undefined,
      doc_status: payload.doc_status || 'POSTED',
      source_ref_id: payload.source_ref_id || null,
      is_auto: false,
    };
    setManualJournalEntries((prev) => [newEntry, ...prev]);
    return newEntry;
  };

  const upsertSmartImportJournalBatch = async (validatedRows = [], options = {}) => {
    const res = applyJournalUpsertBatch(manualJournalEntries, validatedRows, {
      duplicateMode: options.duplicateMode || 'SKIP',
      accountingLockDate: options.accountingLockDate ?? accountingLockDate,
      sourceRefId: options.sourceRefId || 'SMART_IMPORT_WIZARD',
    });

    if (isSupabaseMode() && res.added > 0) {
      const newlyAdded = res.nextEntries.slice(0, res.added);
      const grouped = new Map();
      newlyAdded.forEach((e) => {
        const key = `${e.voucher_no || e.id}__${e.entry_date || ''}`;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(e);
      });
      let persistedCount = 0;
      const errors = [];
      for (const [, grpLines] of grouped.entries()) {
        const first = grpLines[0];
        const vType = String(first.voucher_no || 'NVK').split('-')[0].toUpperCase();
        const rpcRes = await postManualVoucherBundleRemote({
          voucherType: ['PT', 'PC', 'BC', 'BN', 'NK', 'XK', 'NVK', 'PKT'].includes(vType) ? vType : 'NVK',
          voucherDate: first.entry_date || getTodayVN(),
          description: first.description || 'Import Nhật ký chung từ Smart Import',
          stationId: first.station_code || null,
          partnerId: first.partner_id || null,
          partnerName: first.partner_name || '',
          sourceModule: 'SMART_IMPORT_WIZARD',
          sourceRefId: first.voucher_no || null,
          lines: grpLines,
          stations,
          partners,
          b2bCustomers: rawCustomers,
        });
        if (rpcRes?.error) {
          errors.push(`${first.voucher_no || first.entry_date}: ${rpcRes.error}`);
        } else {
          persistedCount += grpLines.length;
        }
      }
      await refreshAccountingPeriod({ silent: true }).catch(() => {});
      if (errors.length > 0) {
        throw new Error(`Đã lưu ${persistedCount} dòng lên Supabase. Lỗi ${errors.length} chứng từ: ${errors.slice(0, 2).join(' | ')}`);
      }
    } else {
      setManualJournalEntries(res.nextEntries);
    }

    return {
      added: res.added,
      updated: res.updated,
      skipped: res.skipped,
      skippedLocked: res.skippedLocked,
    };
  };

  // Bộ đếm số chứng từ theo batch (ngăn trùng số NK/NVK khi import hàng loạt trong 1 vòng lặp React)
  const batchVoucherSeqRef = React.useRef({});

  // Đánh số chứng từ tự động đơn điệu tăng theo High-Water Mark bền vững [LOẠI]-[YYMM]-[STT 4 số]
  // (Ghi chú: Đây là chốt chặn phía local; PostgreSQL Sequence sẽ thay thế khi lên Supabase NOTE 6)
  const generateVoucherNo = useCallback(
    (voucherType = 'NVK', voucherDate = new Date()) => {
      const mergedHwm = {
        ...(voucherHighWaterMark || {}),
        ...(batchVoucherSeqRef.current || {}),
      };
      const { prefix, nextSeq, voucherNo } = nextMonotonicVoucherNo({
        voucherType,
        voucherDate,
        voucherVault,
        highWaterMarks: mergedHwm,
      });
      batchVoucherSeqRef.current[prefix] = nextSeq;
      setVoucherHighWaterMark((prev) => ({
        ...(prev || {}),
        [prefix]: Math.max(Number(prev?.[prefix] || 0), nextSeq),
      }));
      return voucherNo;
    },
    [voucherVault, voucherHighWaterMark, setVoucherHighWaterMark]
  );

  // Lưu hoặc cập nhật snapshot chứng từ vào voucherVault (BẮT BUỘC đủ station_id, debit_account, credit_account, amount > 0)
  const saveVoucherToVault = useCallback(
    async (voucherData, user) => {
      const payloadCheck = validateVoucherVaultPayload(voucherData);
      if (!payloadCheck.valid) {
        return {
          success: false,
          errorCode: payloadCheck.errorCode,
          message: payloadCheck.message,
        };
      }

      const vDate = voucherData.voucher_date || getTodayVN();
      const vType = voucherData.voucher_type || 'NVK';
      const vNo = voucherData.voucher_no || generateVoucherNo(vType, vDate);
      const amount = Number(voucherData.amount);

      const newVoucher = {
        id: voucherData.id || `vv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        voucher_no: vNo,
        voucher_type: vType,
        voucher_date: vDate,
        station_id: String(voucherData.station_id).trim(),
        partner_name: voucherData.partner_name || 'Khách hàng / Đối tác',
        partner_address: voucherData.partner_address || '',
        partner_tax_code: voucherData.partner_tax_code || '',
        reason: voucherData.reason || 'Nghiệp vụ phát sinh',
        debit_account: String(voucherData.debit_account).trim(),
        credit_account: String(voucherData.credit_account).trim(),
        amount,
        amount_in_words: voucherData.amount_in_words || numberToVietnameseWords(amount),
        attached_docs_count: Number(voucherData.attached_docs_count || 1),
        attached_docs_note: voucherData.attached_docs_note || 'Chứng từ gốc kèm theo',
        attached_image_urls: Array.isArray(voucherData.attached_image_urls) ? voucherData.attached_image_urls : [],
        items: Array.isArray(voucherData.items) ? voucherData.items : [],
        doc_status: voucherData.doc_status || 'POSTED',
        source_ref_id: voucherData.source_ref_id || '',
        created_by: user?.name || voucherData.created_by || 'Kế toán tổng hợp',
        created_at: voucherData.created_at || new Date().toISOString(),
      };

      const activeUser = user || userProfile;
      let persistedVoucher = newVoucher;
      if (isSupabaseMode()) {
        const remoteRes = await upsertVoucherVaultRemote(newVoucher, {
          companyId: activeUser?.company_id || userProfile?.company_id || null,
          userProfile: activeUser,
          stations,
        });
        if (remoteRes?.error) {
          return {
            success: false,
            error: remoteRes.error,
            message: remoteRes.error,
          };
        }
        if (remoteRes?.data) {
          persistedVoucher = { ...newVoucher, ...remoteRes.data };
        }
      }

      setVoucherVault((prev) => {
        const list = Array.isArray(prev) ? prev : [];
        const exists = list.some((v) => v.id === persistedVoucher.id || v.voucher_no === persistedVoucher.voucher_no);
        if (exists) {
          return list.map((v) => (v.id === persistedVoucher.id || v.voucher_no === persistedVoucher.voucher_no ? persistedVoucher : v));
        }
        return [persistedVoucher, ...list];
      });

      logAuditEvent({
        action: 'SAVE_VOUCHER_VAULT',
        action_name: `Lưu chứng từ ${persistedVoucher.voucher_no}`,
        module: 'VoucherVault',
        user_id: activeUser?.id || 'ACCOUNTANT',
        user_name: activeUser?.full_name || activeUser?.name || 'Kế toán viên',
        user_role: activeUser?.role_code || 'ACCOUNTANT',
        doc_id: persistedVoucher.voucher_no,
        doc_name: `${persistedVoucher.voucher_type} - ${persistedVoucher.reason}`,
        station_id: persistedVoucher.station_id,
        new_values: { amount: persistedVoucher.amount, debit: persistedVoucher.debit_account, credit: persistedVoucher.credit_account },
      });

      return persistedVoucher;
    },
    [generateVoucherNo, logAuditEvent, setVoucherVault, stations, userProfile]
  );

  // Lập Chứng từ Nghiệp vụ khác (NVK) đa dòng định khoản trên cùng 1 số chứng từ (chuẩn TT99/2025)
  const addManualVoucherBatch = useCallback(
    async (payload, user) => {
      const activeUser = user || userProfile;
      const entryDate = payload.entry_date || payload.voucher_date || getTodayVN();
      if (isPeriodLocked(entryDate)) {
        return { success: false, error: `Kỳ kế toán đến ngày ${accountingLockDate} đã khóa sổ! Không thể hạch toán vào ngày ${entryDate}.` };
      }

      const rawLines = Array.isArray(payload.lines) ? payload.lines : [];
      if (rawLines.length === 0) {
        return { success: false, error: 'Chứng từ NVK phải có ít nhất 1 dòng định khoản!' };
      }

      const validLines = rawLines.map((ln, idx) => ({
        idx: idx + 1,
        description: String(ln.description || payload.reason || '').trim(),
        debit_account: String(ln.debit_account || '').trim(),
        credit_account: String(ln.credit_account || '').trim(),
        partner_id: ln.partner_id || payload.partner_id || null,
        partner_name: ln.partner_name || payload.partner_name || '',
        station_code: ln.station_code || payload.station_code || 'VP',
        is_tax_valid: ln.is_tax_valid !== undefined ? Boolean(ln.is_tax_valid) : payload.is_tax_valid !== undefined ? Boolean(payload.is_tax_valid) : true,
        tax_non_deductible: Boolean(ln.tax_non_deductible || payload.tax_non_deductible || String(ln.debit_account || '').startsWith('811')),
        amount: Math.round(Number(ln.amount || 0)),
      }));

      for (const ln of validLines) {
        if (!ln.debit_account || !ln.credit_account) {
          return { success: false, error: `Dòng ${ln.idx}: Thiếu Tài khoản Nợ hoặc Tài khoản Có!` };
        }
        if (ln.debit_account === ln.credit_account) {
          return { success: false, error: `Dòng ${ln.idx}: Tài khoản Nợ và Có (${ln.debit_account}) không được trùng nhau!` };
        }
        if (ln.amount <= 0) {
          return { success: false, error: `Dòng ${ln.idx}: Số tiền phải lớn hơn 0!` };
        }
        if (/^(131|331|141)/.test(ln.debit_account) || /^(131|331|141)/.test(ln.credit_account)) {
          if (!ln.partner_id) {
            return { success: false, error: `Dòng ${ln.idx}: Định khoản TK công nợ/tạm ứng (${ln.debit_account}/${ln.credit_account}) bắt buộc chọn Đối tượng!` };
          }
        }
        if (/^(511|632|641)/.test(ln.debit_account) || /^(511|632|641)/.test(ln.credit_account)) {
          if (!ln.station_code) {
            return { success: false, error: `Dòng ${ln.idx}: Định khoản TK doanh thu/chi phí trạm (${ln.debit_account}/${ln.credit_account}) bắt buộc chọn Trạm / Đơn vị!` };
          }
        }
      }

      const totalDebit = validLines.reduce((s, l) => s + l.amount, 0);
      const totalCredit = validLines.reduce((s, l) => s + l.amount, 0);
      if (totalDebit !== totalCredit || totalDebit <= 0) {
        return { success: false, error: 'Tổng Nợ và Tổng Có phải cân đối và lớn hơn 0!' };
      }

      const vType = payload.voucher_type || 'NVK';
      const batchId = `nvk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      let vNo = payload.voucher_no || generateVoucherNo(vType, entryDate);
      let remoteVoucherId = null;

      if (isSupabaseMode()) {
        const rpcRes = await postManualVoucherBundleRemote({
          voucherType: vType,
          voucherDate: entryDate,
          description: payload.reason || validLines[0]?.description || 'Chứng từ nghiệp vụ khác',
          stationId: validLines[0]?.station_code || null,
          partnerId: validLines[0]?.partner_id || null,
          partnerName: validLines[0]?.partner_name || '',
          sourceModule: payload.source_module || 'Chứng từ nghiệp vụ khác (NVK)',
          sourceRefId: batchId,
          lines: validLines,
          stations,
          partners,
          b2bCustomers: rawCustomers,
        });
        if (rpcRes?.error) {
          return { success: false, error: `Lỗi ghi sổ Supabase: ${rpcRes.error}` };
        }
        remoteVoucherId = rpcRes?.data?.voucher_id || null;
        if (rpcRes?.data?.voucher_no) vNo = rpcRes.data.voucher_no;
      }

      const savedVoucher = await saveVoucherToVault(
        {
          id: remoteVoucherId || undefined,
          voucher_id: remoteVoucherId || undefined,
          voucher_no: vNo,
          voucher_type: vType,
          voucher_date: entryDate,
          station_id: validLines[0]?.station_code || 'VP',
          partner_name: validLines[0]?.partner_name || 'Nghiệp vụ kế toán tổng hợp',
          reason: payload.reason || validLines[0]?.description || 'Chứng từ nghiệp vụ khác',
          debit_account: [...new Set(validLines.map((l) => l.debit_account))].join(', '),
          credit_account: [...new Set(validLines.map((l) => l.credit_account))].join(', '),
          amount: totalDebit,
          lines: validLines,
          attached_docs_count: validLines.length,
          attached_docs_note: payload.attached_docs_note || `Chứng từ đa dòng (${validLines.length} định khoản)`,
          doc_status: 'POSTED',
          source_ref_id: batchId,
          created_by: activeUser?.full_name || 'Kế toán trưởng',
        },
        activeUser
      );

      const newEntries = validLines.map((ln, idx) => ({
        id: `je-${batchId}-${idx + 1}`,
        voucher_id: remoteVoucherId,
        entry_date: entryDate,
        voucher_no: vNo,
        source_module: payload.source_module || 'Chứng từ nghiệp vụ khác (NVK)',
        station_code: ln.station_code || 'VP',
        description: ln.description || payload.reason || 'Nghiệp vụ kế toán tổng hợp',
        debit_account: ln.debit_account,
        credit_account: ln.credit_account,
        partner_id: ln.partner_id || null,
        partner_name: ln.partner_name || '',
        is_tax_valid: ln.is_tax_valid,
        tax_non_deductible: ln.tax_non_deductible,
        rounding_diff: 0,
        amount: ln.amount,
        is_auto: false,
      }));

      setManualJournalEntries((prev) => [...newEntries, ...prev]);
      if (isSupabaseMode()) {
        refreshAccountingPeriod({ silent: true }).catch(() => {});
      }

      return { success: true, voucher: savedVoucher, voucher_no: vNo, entries: newEntries };
    },
    [userProfile, accountingLockDate, isPeriodLocked, generateVoucherNo, saveVoucherToVault, setManualJournalEntries, stations, partners, rawCustomers, refreshAccountingPeriod]
  );

  // saveDailyReconciliation, postDailyReconciliation, unlockDailyReconciliation, saveSalesInvoices, postSalesInvoicesToLedger được ủy quyền qua createAccountingBccActions (bccSettlementService.js)

  // Helper trích xuất sản lượng nhiên liệu từ HĐĐT M-Invoice đổ sang Tab Đối chiếu EGAS (loại trừ dầu nhớt)
  const getFuelSalesInvoicesForReconcile = useCallback(
    (date, stationId) => {
      const activeSerials = (safeSystemConfig?.mInvoiceConfig?.serialMappings || [])
        .filter((s) => s.status === 'ACTIVE_EGAS')
        .map((s) => s.serial);

      const targetInvs = (Array.isArray(salesInvoices) ? salesInvoices : []).filter((inv) => {
        const matchesDate = inv.invoice_date === date;
        const matchesStation = !stationId || sameStationId(inv.station_id, stationId);
        const matchesSerial = activeSerials.length === 0 || activeSerials.includes(inv.serial);
        const isSigned = inv.invoice_status === 'SIGNED';
        return matchesDate && matchesStation && matchesSerial && isSigned;
      });

      const fuelMap = {};
      let totalB2b = 0;
      let totalRetail = 0;

      targetInvs.forEach((inv) => {
        const isB2b = inv.classification === 'B2B_CREDIT';
        (inv.lines || []).forEach((line) => {
          if (!line.is_fuel) return; // Loại trừ dầu nhớt và dịch vụ
          const fType = line.item_code;
          if (!fuelMap[fType]) {
            fuelMap[fType] = {
              fuel_type: fType,
              fuel_name: line.item_name,
              invoice_count: 0,
              liters: 0,
              pre_tax_amount: 0,
              vat_rate: Number(line.vat_rate || 10),
              vat_amount: 0,
              total_amount: 0,
              retail_part: 0,
              b2b_part: 0,
              cash_part: 0,
              qr_part: 0,
            };
          }
          fuelMap[fType].invoice_count += 1;
          fuelMap[fType].liters += Number(line.quantity || 0);
          fuelMap[fType].pre_tax_amount += Number(line.pre_tax_amount || 0);
          fuelMap[fType].vat_amount += Number(line.vat_amount || 0);
          fuelMap[fType].total_amount += Number(line.total_amount || 0);

          if (isB2b) {
            fuelMap[fType].b2b_part += Number(line.total_amount || 0);
            totalB2b += Number(line.total_amount || 0);
          } else {
            fuelMap[fType].retail_part += Number(line.total_amount || 0);
            fuelMap[fType].cash_part += Number(line.total_amount || 0);
            totalRetail += Number(line.total_amount || 0);
          }
        });
      });

      return {
        lines: Object.values(fuelMap),
        total_invoices: targetInvs.length,
        total_b2b: totalB2b,
        total_retail: totalRetail,
        has_posted_to_ledger: targetInvs.some((inv) => inv.posted_to_ledger === true),
      };
    },
    [salesInvoices, safeSystemConfig]
  );

  const addShareholderEquityLog = async (payload) => {
    const newLog = {
      id: payload.id || `eq-${Date.now()}`,
      tx_date: payload.tx_date || getTodayVN(),
      tx_type: payload.tx_type || 'CAPITAL_CONTRIBUTION',
      from_partner: payload.from_partner || '',
      to_partner: payload.to_partner || '',
      amount: Math.round(Number(payload.amount || 0)),
      ownership_percent_after: Number(payload.ownership_percent_after || 0),
      legal_doc_no: payload.legal_doc_no || '',
      note: payload.note || '',
    };

    setShareholderEquityLogs((prev) => {
      const nextLogs = [newLog, ...(Array.isArray(prev) ? prev : [])];
      if (isSupabaseMode() && userProfile?.company_id) {
        patchSystemConfigExtraRemote({
          companyId: userProfile.company_id,
          patch: { shareholder_equity_logs: nextLogs },
          userId: userProfile.id,
        }).catch(() => {});
      }
      return nextLogs;
    });

    // Khi tạo bản ghi EQUITY_TRANSFER, tự động sinh bút toán chuyển tên chi tiết trên TK 4111 (Nợ 4111 / Có 4111)
    if (newLog.tx_type === 'EQUITY_TRANSFER') {
      const transferVoucher = {
        id: `je-eq-xfer-${Date.now()}`,
        entry_date: newLog.tx_date,
        voucher_no: newLog.legal_doc_no ? `CKV-${newLog.legal_doc_no}` : `CKV-${Date.now().toString().slice(-4)}`,
        source_module: 'Sổ Vốn & Cổ đông',
        station_code: 'VP',
        description: `Chuyển nhượng vốn góp từ bên bán [${newLog.from_partner}] sang bên mua [${newLog.to_partner}] theo VB ${newLog.legal_doc_no || 'chuyển nhượng'}`,
        debit_account: '4111',
        credit_account: '4111',
        partner_id: newLog.from_partner,
        partner_name: `Bán: ${newLog.from_partner} | Mua: ${newLog.to_partner}`,
        partner_credit_id: newLog.to_partner,
        amount: newLog.amount,
        is_tax_valid: true,
        rounding_diff: 0,
        is_auto: true,
      };
      setManualJournalEntries((prev) => [transferVoucher, ...prev]);
    } else if (newLog.tx_type === 'CAPITAL_CONTRIBUTION') {
      // Góp vốn mới: Tăng tiền gửi ngân hàng Nợ 1121 / Có 4111 kèm thông tin thành viên góp
      const contribVoucher = {
        id: `je-eq-contrib-${Date.now()}`,
        entry_date: newLog.tx_date,
        voucher_no: newLog.legal_doc_no ? `GV-${newLog.legal_doc_no}` : `GV-${Date.now().toString().slice(-4)}`,
        source_module: 'Sổ Vốn & Cổ đông',
        station_code: 'VP',
        description: `Góp vốn điều lệ mới từ thành viên [${newLog.from_partner || newLog.to_partner}] theo VB ${newLog.legal_doc_no || 'góp vốn'}`,
        debit_account: '1121',
        credit_account: '4111',
        partner_id: newLog.from_partner || newLog.to_partner,
        partner_name: `Góp vốn: ${newLog.from_partner || newLog.to_partner}`,
        partner_credit_id: newLog.from_partner || newLog.to_partner,
        amount: newLog.amount,
        is_tax_valid: true,
        rounding_diff: 0,
        is_auto: true,
      };
      if (isSupabaseMode()) {
        await postManualVoucherBundleRemote({
          voucherType: 'BC',
          voucherDate: contribVoucher.entry_date,
          description: contribVoucher.description,
          sourceModule: 'Sổ Vốn & Cổ đông',
          lines: [{ debit_account: '1121', credit_account: '4111', amount: contribVoucher.amount, description: contribVoucher.description }],
          stations,
          partners,
          b2bCustomers: rawCustomers,
        }).catch(() => {});
        refreshAccountingPeriod({ silent: true }).catch(() => {});
      }
      setManualJournalEntries((prev) => [contribVoucher, ...prev]);
    }

    return newLog;
  };

  const createAdvanceSettlement = async (payload) => {
    const newSettlement = {
      id: Date.now(),
      settlement_code: `QTTU-2611-0${advanceSettlements.length + 1}`,
      request_code: payload.request_code || '#TU-2611-02',
      employee_name: payload.employee_name,
      station_code: payload.station_code || 'HSP-CH01',
      station_name: payload.station_name || 'Trạm Xăng Dầu Hà Sơn 01 (Tô Ký)',
      settlement_date: payload.settlement_date || getTodayVN(),
      advance_amount: Number(payload.advance_amount || 0),
      actual_spent_amount: Number(payload.actual_spent_amount || 0),
      vat_deductible: Number(payload.vat_deductible || 0),
      invoice_ref: payload.invoice_ref || 'Hóa đơn GTGT hợp lệ',
      expense_account: payload.expense_account || '641',
      note: payload.note || '',
    };
    setAdvanceSettlements((prev) => [newSettlement, ...prev]);
    return newSettlement;
  };

  const recordSupplierPayment = async (payload) => {
    const newPay = {
      id: Date.now(),
      payment_code: `UNC-NCC-2611-0${supplierPayments.length + 1}`,
      supplier_name: payload.supplier_name,
      payment_date: payload.payment_date || getTodayVN(),
      amount: Number(payload.amount || 0),
      bank_account: payload.bank_account || 'Vietcombank - TK Thanh Toán Công Ty',
      note: payload.note || 'Thanh toán công nợ nhập xăng dầu đầu mối',
    };
    setSupplierPayments((prev) => [newPay, ...prev]);
    return newPay;
  };

  // Đánh dấu Đề nghị Chi/Tạm ứng đã lập Phiếu chi / UNC (đồng bộ Supabase chống ghi trùng sau F5)
  const markRequestDisbursed = useCallback(
    (requestId, voucherNo, paymentAccount = '1111-VP', voucherId = null) => {
      if (!requestId) return;
      if (isSupabaseMode()) {
        markRequestDisbursedRemote({ requestId, voucherNo, voucherId }).catch(() => {});
      }
      setRequests((prev) =>
        (Array.isArray(prev) ? prev : []).map((r) =>
          String(r.id) === String(requestId)
            ? {
                ...r,
                disbursed_voucher_id: voucherId || r.disbursed_voucher_id || null,
                disbursed_voucher_no: voucherNo,
                disbursed_account: paymentAccount,
                disbursed_at: getNowTimestampVN(),
                disbursed_by: userProfile?.full_name || 'Kế toán',
              }
            : r
        )
      );
    },
    [setRequests, userProfile]
  );

  // Tạo chứng từ Thu/Chi Tiền mặt (PT/PC), Tiền gửi (BC/BN) hoặc Chuyển tiền nội bộ 1 chứng từ duy nhất
  const createCashOrBankVoucher = useCallback(
    async (payload, user) => {
      const activeUser = user || userProfile;
      const entryDate = payload.voucher_date || payload.entry_date || getTodayVN();
      if (isPeriodLocked(entryDate)) {
        return { success: false, error: `Kỳ kế toán ngày ${entryDate} đã bị khóa sổ!` };
      }

      const vType = payload.voucher_type || 'PC'; // 'PT' | 'PC' | 'BC' | 'BN'
      const debitAcc = String(payload.debit_account || '').trim();
      const creditAcc = String(payload.credit_account || '').trim();
      const amount = Math.round(Number(payload.amount || 0));

      if (!debitAcc || !creditAcc) {
        return { success: false, error: 'Thiếu Tài khoản Nợ hoặc Tài khoản Có!' };
      }
      if (debitAcc === creditAcc) {
        return { success: false, error: 'Tài khoản Nợ và Tài khoản Có không được trùng nhau!' };
      }
      if (amount <= 0) {
        return { success: false, error: 'Số tiền chứng từ phải lớn hơn 0!' };
      }

      let vNo = payload.voucher_no || generateVoucherNo(vType, entryDate);
      const isInternalTransfer = Boolean(payload.is_internal_transfer);
      let remoteVoucherId = null;

      if (isSupabaseMode()) {
        const rpcRes = await postManualVoucherBundleRemote({
          voucherType: vType,
          voucherDate: entryDate,
          description: payload.reason || payload.description || 'Nghiệp vụ quỹ / ngân hàng',
          stationId: payload.station_id || activeUser?.station_code || null,
          partnerId: payload.partner_id || null,
          partnerName: payload.partner_name || '',
          isInternalTransfer,
          sourceModule: isInternalTransfer ? 'Chuyển tiền nội bộ' : 'Quỹ & Ngân hàng',
          sourceRefId: payload.source_ref_id || null,
          lines: [
            {
              description: payload.reason || payload.description || 'Nghiệp vụ quỹ / ngân hàng',
              debit_account: debitAcc,
              credit_account: creditAcc,
              amount,
              station_id: payload.station_id || activeUser?.station_code || null,
              partner_id: payload.partner_id || null,
              partner_name: payload.partner_name || '',
            },
          ],
          stations,
          partners,
          b2bCustomers: rawCustomers,
        });
        if (rpcRes?.error) {
          return { success: false, error: `Lỗi ghi sổ Supabase: ${rpcRes.error}` };
        }
        remoteVoucherId = rpcRes?.data?.voucher_id || null;
        if (rpcRes?.data?.voucher_no) vNo = rpcRes.data.voucher_no;
      }

      const savedVoucher = await saveVoucherToVault(
        {
          id: remoteVoucherId || undefined,
          voucher_id: remoteVoucherId || undefined,
          voucher_no: vNo,
          voucher_type: vType,
          voucher_date: entryDate,
          station_id: payload.station_id || activeUser?.station_code || 'VP',
          partner_name: payload.partner_name || 'Nội bộ doanh nghiệp',
          partner_address: payload.partner_address || '',
          partner_tax_code: payload.partner_tax_code || '',
          reason: payload.reason || payload.description || 'Nghiệp vụ quỹ / ngân hàng',
          debit_account: debitAcc,
          credit_account: creditAcc,
          amount,
          attached_docs_count: Number(payload.attached_docs_count || 1),
          attached_docs_note: payload.attached_docs_note || 'Chứng từ gốc kèm theo',
          attached_image_urls: Array.isArray(payload.attached_image_urls) ? payload.attached_image_urls : [],
          doc_status: 'POSTED',
          source_ref_id: payload.source_ref_id || '',
          created_by: activeUser?.full_name || 'Kế toán viên',
        },
        activeUser
      );

      await addManualJournalEntry({
        id: `je-cashbank-${remoteVoucherId || Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        voucher_id: remoteVoucherId,
        _skipRemoteRpc: isSupabaseMode(),
        entry_date: entryDate,
        voucher_no: vNo,
        source_module: isInternalTransfer
          ? 'Chuyển tiền nội bộ (1111/1121)'
          : vType === 'PT' || vType === 'PC'
          ? 'Quỹ Tiền mặt (1111)'
          : 'Tiền gửi Ngân hàng (1121)',
        station_code: payload.station_id || activeUser?.station_code || 'VP',
        description: payload.reason || payload.description || 'Nghiệp vụ thu/chi quỹ & ngân hàng',
        debit_account: debitAcc,
        credit_account: creditAcc,
        partner_id: payload.partner_id || null,
        partner_name: payload.partner_name || '',
        is_tax_valid: payload.is_tax_valid !== undefined ? Boolean(payload.is_tax_valid) : true,
        amount,
      });

      if (payload.request_id) {
        markRequestDisbursed(payload.request_id, vNo, creditAcc, remoteVoucherId);
      }

      if (payload.purchase_invoice_id) {
        const paidByBank = creditAcc.startsWith('112');
        const targetInv = (purchaseInvoices || []).find((i) => String(i.id) === String(payload.purchase_invoice_id));
        const nextPaid = Number(targetInv?.paid_amount || 0) + amount;
        const invTotal = Number(targetInv?.total_amount || 0);
        const isFull = nextPaid >= invTotal - 1;
        const nextPayStatus = isFull ? (paidByBank ? 'PAID_BANK' : 'PAID_CASH_VP') : 'PARTIAL';
        if (isSupabaseMode()) {
          await syncInvoicePaymentStatusRemote({
            table: 'purchase_invoices',
            invoiceId: payload.purchase_invoice_id,
            paidAmount: nextPaid,
            paymentStatus: nextPayStatus,
            voucherNo: vNo,
            paymentDate: entryDate,
          });
        }
        setPurchaseInvoices((prev) =>
          (prev || []).map((inv) =>
            String(inv.id) !== String(payload.purchase_invoice_id)
              ? inv
              : {
                  ...inv,
                  paid_amount: nextPaid,
                  paid_voucher_no: vNo,
                  payment_date: entryDate,
                  payment_status: nextPayStatus,
                }
          )
        );
      }

      if (payload.sales_invoice_id) {
        const targetInv = (salesInvoices || []).find((i) => String(i.id) === String(payload.sales_invoice_id));
        const nextPaid = Number(targetInv?.paid_amount || 0) + amount;
        const invTotal = Number(targetInv?.total_amount || targetInv?.amount_after_vat || 0);
        const isFull = nextPaid >= invTotal - 1;
        const nextPayStatus = isFull ? 'PAID' : 'PARTIAL';
        if (isSupabaseMode()) {
          await syncInvoicePaymentStatusRemote({
            table: 'sales_invoices',
            invoiceId: payload.sales_invoice_id,
            paidAmount: nextPaid,
            paymentStatus: nextPayStatus,
            voucherNo: vNo,
            paymentDate: entryDate,
          });
        }
        setSalesInvoices((prev) =>
          (prev || []).map((inv) =>
            String(inv.id) !== String(payload.sales_invoice_id)
              ? inv
              : {
                  ...inv,
                  paid_amount: nextPaid,
                  paid_voucher_no: vNo,
                  payment_date: entryDate,
                  payment_status: nextPayStatus,
                }
          )
        );
      }

      if (isSupabaseMode()) {
        refreshAccountingPeriod({ silent: true }).catch(() => {});
      }

      return { success: true, voucher: savedVoucher, voucher_no: vNo };
    },
    [
      userProfile,
      isPeriodLocked,
      generateVoucherNo,
      saveVoucherToVault,
      addManualJournalEntry,
      markRequestDisbursed,
      stations,
      partners,
      rawCustomers,
      refreshAccountingPeriod,
    ]
  );

  // Đánh lại số chứng từ liên tục trong tháng [0001 -> N]
  const renumberVouchersInMonth = useCallback(
    async (voucherType, monthKey = '2026-11', user) => {
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán trưởng mới có quyền đánh lại số chứng từ!' };
      }

      const lastDayOfMonth = getLastDayOfMonth(monthKey);
      if (isPeriodLocked(lastDayOfMonth)) {
        return { success: false, message: `Kỳ kế toán ${monthKey} đã bị khóa cứng. Không được phép đánh lại số!` };
      }

      const yy = monthKey.slice(2, 4);
      const mm = monthKey.slice(5, 7);
      const prefix = `${voucherType}-${yy}${mm}-`;

      const list = Array.isArray(voucherVault) ? voucherVault : [];
      const vouchersInMonth = list
        .filter((v) => v.voucher_type === voucherType && (v.voucher_date || '').startsWith(monthKey))
        .sort((a, b) => (a.voucher_date || '').localeCompare(b.voucher_date || '') || (a.created_at || '').localeCompare(b.created_at || ''));

      if (vouchersInMonth.length === 0) {
        return { success: false, message: `Không có chứng từ loại ${voucherType} nào trong tháng ${monthKey} để đánh số lại.` };
      }

      const oldToNewMap = {};
      const updatedVouchers = vouchersInMonth.map((v, index) => {
        const newNo = `${prefix}${String(index + 1).padStart(4, '0')}`;
        oldToNewMap[v.voucher_no] = newNo;
        return { ...v, voucher_no: newNo };
      });

      setVoucherVault((prev) => {
        const prevList = Array.isArray(prev) ? prev : [];
        const updatedIds = new Set(updatedVouchers.map((v) => v.id));
        return [...updatedVouchers, ...prevList.filter((v) => !updatedIds.has(v.id))];
      });

      setManualJournalEntries((prev) => {
        const prevList = Array.isArray(prev) ? prev : [];
        return prevList.map((je) => {
          if (oldToNewMap[je.voucher_no]) {
            return { ...je, voucher_no: oldToNewMap[je.voucher_no] };
          }
          return je;
        });
      });

      logAuditEvent({
        action: 'RENUMBER_VOUCHERS',
        action_name: `Đánh lại số chứng từ ${voucherType} kỳ ${monthKey}`,
        module: 'VoucherVault',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || 'Kế toán trưởng',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: `${voucherType}-${monthKey}`,
        doc_name: `Đánh lại liên tục từ 0001 đến ${String(updatedVouchers.length).padStart(4, '0')}`,
        station_id: 'ALL',
        new_values: { count: updatedVouchers.length, mappings: oldToNewMap },
      });

      return { success: true, count: updatedVouchers.length, mappings: oldToNewMap };
    },
    [voucherVault, isPeriodLocked, logAuditEvent, setVoucherVault, setManualJournalEntries]
  );

  // Bảng xem trước Giá vốn BQGQ tách rõ 3 luồng (Thương mại + CPNB + Hao hụt vượt trần)
  const getMonthlyCOGSPreview = useCallback(
    (monthKey) => {
      return computeMonthlyCOGSUnified({
        monthKey,
        openingBalances,
        tankDeliveries,
        inventoryBatches,
        shiftLogs,
        internalSupplyLogs,
        tankLogs,
        purchaseInvoices,
        itemsCatalog,
        xmlInputInvoices,
        systemConfig: safeSystemConfig,
      });
    },
    [openingBalances, tankDeliveries, inventoryBatches, shiftLogs, internalSupplyLogs, tankLogs, purchaseInvoices, salesInvoices, itemsCatalog, xmlInputInvoices, safeSystemConfig]
  );

  // Tính & Hạch toán Giá vốn xuất kho BQGQ cuối kỳ tách rõ 3 luồng (idempotent & append-only)
  const calculateAndPostMonthlyCOGS = useCallback(
    async (monthKey, options = {}, user) => {
      const validMonth = validateRequiredMonthKey(monthKey);
      if (!validMonth) {
        return { success: false, errorCode: 'MISSING_PERIOD_MONTH', message: 'Bắt buộc truyền kỳ tháng hợp lệ (YYYY-MM) để hạch toán giá vốn BQGQ!' };
      }
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền tính và hạch toán giá vốn BQGQ!' };
      }

      const lastDay = getLastDayOfMonth(validMonth);
      if (isPeriodLocked(lastDay)) {
        return { success: false, message: `Kỳ kế toán ${validMonth} đã bị khóa sổ. Không thể hạch toán thêm giá vốn!` };
      }

      const preview = getMonthlyCOGSPreview(validMonth);
      if (!preview?.success) {
        return {
          success: false,
          errorCode: preview?.errorCode || 'COGS_CALC_FAILED',
          message: preview?.message || 'Không thể tính giá vốn BQGQ do thiếu dữ liệu đầu vào!',
          preview,
        };
      }

      const plan = buildMonthlyCOGSJournalPlan({
        monthKey: validMonth,
        preview,
        existingEntries: allJournalEntries,
        options,
        user,
      });

      if (plan.alreadyPosted) {
        return {
          success: true,
          alreadyPosted: true,
          idempotent: true,
          message: `Kỳ ${validMonth} đã hạch toán giá vốn BQGQ khớp 100% — không tạo bản ghi trùng.`,
          preview,
          totalCOGS: preview.totalAllCOGS,
          totalSurplusAmount: preview.totalSurplusAmount,
          details: preview.details,
          voucherNo: plan.voucherNoCommercial,
        };
      }

      if (isSupabaseMode()) {
        const remoteRes = await postMonthlyCogsRemote({
          validMonth,
          lastDay,
          plan,
          stations,
          partners,
          b2bCustomers: rawCustomers,
          companyId: userProfile?.company_id || '',
        });
        if (!remoteRes.success) {
          return {
            success: false,
            message: remoteRes.message || 'Không thể ghi sổ giá vốn BQGQ lên Supabase.',
          };
        }
        await refreshAccountingPeriod({ silent: true });
        return {
          success: true,
          preview,
          totalCOGS: preview.totalAllCOGS,
          totalSurplusAmount: preview.totalSurplusAmount,
          details: preview.details,
          voucherNo: remoteRes.primaryVoucherNo || plan.voucherNoCommercial,
          vouchers: remoteRes.voucherNos,
          requiresChiefAccountantConfirmation: plan.requiresChiefAccountantConfirmation,
          pendingSurplus3381Approval: plan.pendingSurplus3381Approval,
        };
      }

      for (const vp of plan.vaultPayloads) {
        await saveVoucherToVault(
          {
            ...vp,
            amount_in_words: numberToVietnameseWords(vp.amount),
            attached_docs_count: preview.details?.length || 1,
            attached_docs_note: 'Bảng tính chi tiết đơn giá BQGQ 3 luồng chuẩn TT99',
          },
          user
        );
      }

      if (plan.entriesToAppend.length > 0) {
        setManualJournalEntries((prev) => [...plan.entriesToAppend, ...(Array.isArray(prev) ? prev : [])]);
      }

      logAuditEvent({
        action: 'CALCULATE_MONTHLY_COGS',
        action_name: `Tính giá vốn BQGQ 3 luồng tháng ${validMonth}`,
        module: 'GeneralAccounting',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || 'Kế toán trưởng',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: plan.voucherNoCommercial,
        doc_name: `Giá vốn BQGQ 3 luồng kỳ ${validMonth}`,
        station_id: 'ALL',
        new_values: {
          totalCommercialAmount: preview.totalCommercialAmount,
          totalCpnbAmount: preview.totalCpnbAmount,
          totalExcessLossAmount: preview.totalExcessLossAmount,
          totalSurplusAmount: preview.totalSurplusAmount,
          requiresChiefAccountantConfirmation: plan.requiresChiefAccountantConfirmation,
          pendingSurplus3381Approval: plan.pendingSurplus3381Approval,
        },
      });

      return {
        success: true,
        preview,
        totalCOGS: preview.totalAllCOGS,
        totalSurplusAmount: preview.totalSurplusAmount,
        details: preview.details,
        voucherNo: plan.voucherNoCommercial,
        vouchers: plan.entriesToAppend.map((e) => e.voucher_no),
        requiresChiefAccountantConfirmation: plan.requiresChiefAccountantConfirmation,
        pendingSurplus3381Approval: plan.pendingSurplus3381Approval,
      };
    },
    [allJournalEntries, isPeriodLocked, getMonthlyCOGSPreview, saveVoucherToVault, setManualJournalEntries, logAuditEvent, numberToVietnameseWords, stations, partners, rawCustomers, userProfile?.company_id, refreshAccountingPeriod]
  );

  // Xử lý số dư Thừa kiểm kê xăng dầu bồn ngầm (TK 3381)
  const settle3381Surplus = useCallback(
    async (monthKey, targetAccount = '632', note = '', user) => {
      const validMonth = validateRequiredMonthKey(monthKey);
      if (!validMonth) {
        return { success: false, errorCode: 'MISSING_PERIOD_MONTH', message: 'Bắt buộc truyền kỳ tháng hợp lệ (YYYY-MM) khi xử lý số dư TK 3381!' };
      }
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán trưởng mới có quyền xử lý số dư TK 3381!' };
      }
      const lastDay = getLastDayOfMonth(validMonth);
      if (isPeriodLocked(lastDay)) {
        return { success: false, message: `Kỳ kế toán ${validMonth} đã bị khóa sổ!` };
      }

      const allEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
      const prefix = `XL-3381-${validMonth.replace('-', '')}`;
      const entries3381 = allEntries.filter(
        (e) => (e.entry_date || '').startsWith(validMonth) &&
               !e.is_cancelled &&
               String(e.doc_status || 'POSTED').toUpperCase() === 'POSTED' &&
               !(e.voucher_no || '').startsWith(prefix) &&
               (e.credit_account === '3381' || e.debit_account === '3381')
      );
      const credit3381 = entries3381.filter((e) => e.credit_account === '3381').reduce((s, e) => s + Number(e.amount || 0), 0);
      const debit3381 = entries3381.filter((e) => e.debit_account === '3381').reduce((s, e) => s + Number(e.amount || 0), 0);
      const balance3381 = credit3381 - debit3381;

      if (balance3381 <= 0) {
        return { success: false, message: `Kỳ ${validMonth} không có số dư thừa bồn TK 3381 đã duyệt cần xử lý (Số dư Có: ${balance3381.toLocaleString('vi-VN')} đ)!` };
      }

      const validTarget = targetAccount === '711' ? '711' : '632';
      const isOffsetCOGS = validTarget === '632';
      const voucherNo = `${prefix}-01`;
      const entryDate = lastDay;

      const newEntry = {
        id: `je-settle-3381-${validMonth}-${Date.now()}`,
        entry_date: entryDate,
        voucher_no: voucherNo,
        source_module: 'PERIOD_CLOSE',
        source_ref_id: voucherNo,
        station_code: 'TOAN_CTY',
        description: isOffsetCOGS
          ? `Quyết định xử lý số dư thừa kiểm kê TK 3381 bù trừ giảm giá vốn hao hụt (TK 632) kỳ ${validMonth}${note ? ` - ${note}` : ''}`
          : `Quyết định xử lý số dư thừa kiểm kê TK 3381 ghi nhận Thu nhập khác (TK 711) kỳ ${validMonth}${note ? ` - ${note}` : ''}`,
        debit_account: '3381',
        credit_account: validTarget,
        amount: balance3381,
        is_auto: true,
        doc_status: 'POSTED',
        created_by: user?.name || 'Kế toán tổng hợp',
        created_at: getNowTimestampVN ? getNowTimestampVN() : new Date().toISOString(),
      };

      await saveVoucherToVault({
        voucher_no: voucherNo,
        voucher_type: 'NVK',
        voucher_date: entryDate,
        station_id: 'ALL',
        partner_name: 'Hội đồng xử lý kiểm kê vật tư xăng dầu',
        reason: isOffsetCOGS
          ? `Bù trừ số dư thừa xăng dầu kiểm kê TK 3381 vào giá vốn TK 632 kỳ ${validMonth}`
          : `Ghi nhận thu nhập khác TK 711 từ số dư thừa kiểm kê xăng dầu TK 3381 kỳ ${validMonth}`,
        debit_account: '3381',
        credit_account: validTarget,
        amount: balance3381,
        amount_in_words: numberToVietnameseWords(balance3381),
        attached_docs_count: 1,
        attached_docs_note: 'Quyết định / Biên bản xử lý kết quả kiểm kê bồn bể',
        doc_status: 'POSTED',
      }, user);

      if (isSupabaseMode()) {
        const glRes = await postPeriodOrAdjustmentVoucherRemote({
          voucherType: 'NVK',
          voucherDate: newEntry.entry_date,
          description: newEntry.description,
          isAuto: true,
          sourceModule: 'SETTLE_3381_SURPLUS',
          idempotencyKey: `settle-3381:${monthKey}:${voucherNo}`,
          stations,
          partners,
          lines: [{ debit_account: newEntry.debit_account, credit_account: newEntry.credit_account, amount: balance3381, description: newEntry.description }],
        });
        if (glRes?.error) return { success: false, message: `Lỗi ghi bút toán xử lý 3381 lên Supabase: ${glRes.error}` };
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [newEntry, ...(Array.isArray(prev) ? prev : [])]);
      }

      logAuditEvent({
        action: 'SETTLE_3381_SURPLUS',
        action_name: `Xử lý thừa kiểm kê TK 3381 kỳ ${monthKey}`,
        module: 'GeneralAccounting',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || 'Kế toán trưởng',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: voucherNo,
        doc_name: `Xử lý TK 3381 sang TK ${validTarget}`,
        station_id: 'ALL',
        new_values: { amount: balance3381, targetAccount: validTarget, note },
      });

      return { success: true, voucherNo, amount: balance3381, targetAccount: validTarget };
    },
    [allJournalEntries, isPeriodLocked, saveVoucherToVault, setManualJournalEntries, logAuditEvent, numberToVietnameseWords]
  );

  // runPeriodClosing được ủy quyền qua createAccountingBccActions (bccSettlementService.js)

  // Tính trước Thuế TNDN lũy kế YTD 6 chỉ tiêu phục vụ hiển thị preview trên UI
  const getCITCumulativeYTD = useCallback(
    (periodKey, citRateInput) => {
      const validPeriod = validateRequiredMonthKey(periodKey) || '2026-11';
      const fiscalYear = validPeriod.split('-')[0];
      const allEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
      const prefix = `KC-${validPeriod.replace('-', '')}`;

      // 1. Số liệu tháng hiện tại
      const monthEntries = allEntries.filter(
        (e) =>
          (e.entry_date || '').startsWith(validPeriod) &&
          !e.is_cancelled &&
          String(e.doc_status || 'POSTED').toUpperCase() === 'POSTED' &&
          e.debit_account !== '911' &&
          e.credit_account !== '911' &&
          !(e.voucher_no || '').startsWith(prefix)
      );

      const rev511 = monthEntries.filter((e) => e.credit_account === '5111' || e.credit_account === '511').reduce((s, e) => s + Number(e.amount || 0), 0);
      const discount5211 = monthEntries.filter((e) => e.debit_account === '5211' || e.debit_account?.startsWith('521')).reduce((s, e) => s + Number(e.amount || 0), 0);
      const netRev511 = Math.max(0, rev511 - discount5211);
      const rev515 = monthEntries.filter((e) => e.credit_account === '515').reduce((s, e) => s + Number(e.amount || 0), 0);
      const rev711 = monthEntries.filter((e) => e.credit_account === '711').reduce((s, e) => s + Number(e.amount || 0), 0);
      const monthRev = netRev511 + rev515 + rev711;

      const exp632 = monthEntries.filter((e) => e.debit_account === '632').reduce((s, e) => s + Number(e.amount || 0), 0);
      const exp641 = monthEntries.filter((e) => e.debit_account === '641').reduce((s, e) => s + Number(e.amount || 0), 0);
      const exp642 = monthEntries.filter((e) => e.debit_account === '642').reduce((s, e) => s + Number(e.amount || 0), 0);
      const exp635 = monthEntries.filter((e) => e.debit_account === '635' || e.debit_account?.startsWith('635')).reduce((s, e) => s + Number(e.amount || 0), 0);
      const exp811 = monthEntries.filter((e) => e.debit_account === '811' || e.debit_account?.startsWith('811')).reduce((s, e) => s + Number(e.amount || 0), 0);
      const monthExp = exp632 + exp641 + exp642 + exp635 + exp811;
      const monthProfit = monthRev - monthExp;

      // 2. Số liệu lũy kế YTD
      const yearEntries = allEntries.filter(
        (e) =>
          (e.entry_date || '').startsWith(fiscalYear) &&
          (e.entry_date || '').slice(0, 7) <= validPeriod &&
          !e.is_cancelled &&
          String(e.doc_status || 'POSTED').toUpperCase() === 'POSTED' &&
          e.debit_account !== '911' &&
          e.credit_account !== '911' &&
          !(e.voucher_no || '').startsWith('KC-')
      );

      const ytdRev511 = yearEntries.filter((e) => e.credit_account === '5111' || e.credit_account === '511').reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdDisc5211 = yearEntries.filter((e) => e.debit_account === '5211' || e.debit_account?.startsWith('521')).reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdNetRev511 = Math.max(0, ytdRev511 - ytdDisc5211);
      const ytdRev515 = yearEntries.filter((e) => e.credit_account === '515').reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdRev711 = yearEntries.filter((e) => e.credit_account === '711').reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdTotalRev = ytdNetRev511 + ytdRev515 + ytdRev711;

      const ytdExp632 = yearEntries.filter((e) => e.debit_account === '632').reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdExp641 = yearEntries.filter((e) => e.debit_account === '641').reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdExp642 = yearEntries.filter((e) => e.debit_account === '642').reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdExp635 = yearEntries.filter((e) => e.debit_account === '635' || e.debit_account?.startsWith('635')).reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdExp811 = yearEntries.filter((e) => e.debit_account === '811' || e.debit_account?.startsWith('811')).reduce((s, e) => s + Number(e.amount || 0), 0);
      const ytdTotalExp = ytdExp632 + ytdExp641 + ytdExp642 + ytdExp635 + ytdExp811;

      const lnttYtd = ytdTotalRev - ytdTotalExp;
      const ytdB4Entries = yearEntries.filter((e) => e.tax_non_deductible === true);
      const b4Ytd = ytdB4Entries.reduce((s, e) => s + Number(e.amount || 0), 0);
      const fifo = applyTaxLossCarryforwardFIFO({
        losses: normalizeTaxLossCarryforwards(safeSystemConfig),
        currentYear: Number(fiscalYear),
        taxableProfitBeforeLoss: lnttYtd + b4Ytd,
      });
      const priorYearLossCarry = fifo.utilizedTotal;
      const tnttYtd = fifo.taxableIncomeAfterLoss;
      const resolvedCit = resolveEffectiveCitRate({
        priorYearRevenue: safeSystemConfig?.accountingTax?.priorYearRevenue ?? 0,
        isAffiliateOrExcluded: Boolean(safeSystemConfig?.accountingTax?.isAffiliateOrExcluded),
        customOverrideRate: citRateInput,
      });
      const citRateNum = resolvedCit.rate;
      const citTaxYtdRequired = tnttYtd > 0 ? Math.round(tnttYtd * (citRateNum / 100)) : 0;

      const priorEntries = allEntries.filter(
        (e) =>
          (e.entry_date || '').startsWith(fiscalYear) &&
          (e.entry_date || '').slice(0, 7) < validPeriod &&
          !(e.voucher_no || '').startsWith(prefix)
      );
      const cit8211AlreadyAccruedPrior = priorEntries.reduce((s, e) => {
        if (e.debit_account === '8211' && e.credit_account === '3334') return s + Number(e.amount || 0);
        if (e.debit_account === '3334' && e.credit_account === '8211') return s - Number(e.amount || 0);
        return s;
      }, 0);

      const citDiffThisMonth = citTaxYtdRequired - cit8211AlreadyAccruedPrior;

      return {
        fiscalYear,
        monthRev,
        monthExp,
        monthProfit,
        lnttYtd,
        b4Ytd,
        priorYearLossCarry,
        tnttYtd,
        citRateNum,
        citTaxYtdRequired,
        cit8211AlreadyAccruedPrior,
        citDiffThisMonth,
      };
    },
    [allJournalEntries, systemConfig, safeSystemConfig]
  );

  const cancelPeriodClosing = useCallback(
    async (periodKey = '2026-11', reason = 'Hủy kết chuyển để điều chỉnh số liệu', user) => {
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán trưởng mới có quyền hủy kết chuyển!' };
      }

      const lastDay = getLastDayOfMonth(periodKey);
      if (isPeriodLocked(lastDay)) {
        return { success: false, message: `Kỳ kế toán ${periodKey} (đến ngày ${lastDay}) đã bị khóa sổ. Cấm hủy kết chuyển!` };
      }

      const rawPeriod = periodKey.replace('-', '');
      const prefix = `KC-${rawPeriod}`;
      const closingPrefixes = [
        prefix,
        `GV-BQGQ-${rawPeriod}`,
        `CPNB-${rawPeriod}`,
        `HHVT-${rawPeriod}`,
        `PB-1562-${rawPeriod}`,
        `THUA-3381-${rawPeriod}`,
        `TT-131KL-${rawPeriod}`,
      ];

      const isClosingVoucher = (vNo) => closingPrefixes.some((p) => (vNo || '').startsWith(p));

      setManualJournalEntries((prev) => {
        const prevList = Array.isArray(prev) ? prev : [];
        return prevList.filter((e) => !isClosingVoucher(e.voucher_no));
      });

      setVoucherVault((prev) => {
        const prevList = Array.isArray(prev) ? prev : [];
        return prevList.filter((v) => !isClosingVoucher(v.voucher_no));
      });

      setMonthlyClosingSteps((prev) => {
        const copy = { ...(prev || {}) };
        delete copy[periodKey];
        return copy;
      });

      logAuditEvent({
        action: 'CANCEL_PERIOD_CLOSING',
        action_name: `Hủy kết chuyển cuối kỳ ${periodKey}`,
        module: 'GeneralAccounting',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || 'Kế toán trưởng',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: prefix,
        doc_name: `Hủy kết chuyển kỳ ${periodKey}: ${reason}`,
        station_id: 'ALL',
        new_values: { periodKey, reason },
      });

      return { success: true, message: `Đã hủy toàn bộ bút toán kết chuyển và giá vốn BQGQ kỳ ${periodKey}.` };
    },
    [isPeriodLocked, logAuditEvent, setManualJournalEntries, setVoucherVault, setMonthlyClosingSteps]
  );

  // calculateBCCStationSettlement, postBCCStationSettlement, payoutBCCPartner được ủy quyền qua createAccountingBccActions (bccSettlementService.js — 0 Mock ở Supabase mode)

  // 3b. Tất toán lệch làm tròn 131-KL cuối tháng (NOTE 1 & Mục 2.21)
  const settle131KLRounding = useCallback(
    async (monthKey, currentUser = null, options = {}) => {
      const validMonth = validateRequiredMonthKey(monthKey);
      if (!validMonth) {
        return { success: false, errorCode: 'MISSING_PERIOD_MONTH', message: 'Bắt buộc truyền kỳ tháng hợp lệ (YYYY-MM) khi tất toán 131-KL!' };
      }
      const userRole = currentUser?.role_code || userProfile?.role_code;
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(userRole)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền Tất toán làm tròn 131-KL!' };
      }

      const entryDate = getLastDayOfMonth(validMonth);
      if (isPeriodLocked(entryDate)) {
        return {
          success: false,
          errorCode: 'PERIOD_LOCKED',
          message: `Kỳ kế toán ${validMonth} (${entryDate}) đã khóa sổ — không thể tất toán lệch làm tròn 131-KL!`,
        };
      }

      const configuredTol = safeSystemConfig?.accountingTax?.monthly_rounding_tolerance;
      if (configuredTol === undefined || configuredTol === null) {
        return {
          success: false,
          errorCode: 'MISSING_ROUNDING_TOLERANCE_CONFIG',
          message: 'Chưa cấu hình ngưỡng làm tròn cuối tháng (monthly_rounding_tolerance) trong Cài đặt hệ thống!',
        };
      }
      const maxTol = Number(configuredTol);

      const allEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
      const monthEntries = allEntries.filter(
        (e) => (e.entry_date || '').startsWith(validMonth) && !e.is_cancelled && e.doc_status !== 'CANCELLED'
      );

      // Tính số dư 131-KL trong tháng
      const dr131KL = monthEntries
        .filter((e) => e.debit_account === '131-KL')
        .reduce((sum, e) => sum + Number(e.amount || 0), 0);
      const cr131KL = monthEntries
        .filter((e) => e.credit_account === '131-KL')
        .reduce((sum, e) => sum + Number(e.amount || 0), 0);
      const net131KL = dr131KL - cr131KL;

      if (net131KL === 0) {
        return { success: false, message: 'Tài khoản 131-KL trong tháng đã cân bằng hoàn hảo (0 đ). Không cần tất toán!' };
      }

      if (Math.abs(net131KL) > maxTol) {
        return {
          success: false,
          message: `Lệch 131-KL (${Math.abs(net131KL).toLocaleString('vi-VN')} đ) vượt ngưỡng cho phép (${maxTol.toLocaleString('vi-VN')} đ). Cần đối chiếu lại M-Invoice/M16 hoặc lập bút toán bồi thường hụt két (Nợ 1388 / Có 131-KL)!`,
        };
      }

      const isDebit131KL = net131KL > 0; // Hóa đơn > Tiền nộp thực tế -> Nợ 811 [B4] / Có 131-KL
      if (isDebit131KL && options?.confirmed === false) {
        return {
          success: false,
          errorCode: 'REQUIRES_ACCOUNTANT_CONFIRMATION',
          message: 'Bút toán đưa vào Nợ TK 811 [B4] (chi phí không được trừ) cần xác nhận của Kế toán trước khi ghi sổ!',
        };
      }

      // Kiểm tra xem tháng này đã có bút toán tất toán làm tròn chưa
      const existingRounding = allEntries.find(
        (e) => (e.entry_date || '').startsWith(validMonth) && e.source_module === 'ROUNDING_SETTLEMENT'
      );
      if (existingRounding) {
        return { success: false, message: `Tháng ${validMonth} đã có chứng từ tất toán làm tròn ${existingRounding.voucher_no}!` };
      }

      const voucherNo = `NVK-${validMonth.replace('-', '')}-ROUND`;
      const diffAmt = Math.abs(net131KL);

      const entry = {
        id: `je-round-131kl-${validMonth}-${Date.now()}`,
        entry_date: entryDate,
        voucher_no: voucherNo,
        source_module: 'ROUNDING_SETTLEMENT',
        source_ref_id: voucherNo,
        station_code: 'TOAN_CTY',
        description: isDebit131KL
          ? `Tất toán số lẻ hóa đơn bán lẻ M16 tháng ${validMonth} (Chỉ tiêu B4)`
          : `Tất toán số thừa nộp tiền ca bán lẻ tháng ${validMonth}`,
        debit_account: isDebit131KL ? '811' : '131-KL',
        credit_account: isDebit131KL ? '131-KL' : '711',
        amount: diffAmt,
        partner_id: 'KH-LE',
        partner_name: 'Khách lẻ vãng lai',
        is_non_deductible_b4: isDebit131KL,
        tax_non_deductible: isDebit131KL,
        accountant_confirmed_b4: isDebit131KL,
        is_auto: true,
        doc_status: 'POSTED',
        created_by: currentUser?.full_name || userProfile?.full_name || 'Kế toán tổng hợp',
        created_at: new Date().toISOString(),
      };

      if (isSupabaseMode()) {
        const glRes = await postPeriodOrAdjustmentVoucherRemote({
          voucherType: 'NVK',
          voucherDate: entryDate,
          description: entry.description,
          isAuto: true,
          sourceModule: 'ROUNDING_131_KL',
          idempotencyKey: `round-131kl:${monthKey}:${voucherNo}`,
          stations,
          partners,
          lines: [{ debit_account: entry.debit_account, credit_account: entry.credit_account, amount: diffAmt, description: entry.description, tax_non_deductible_b4: isDebit131KL }],
        });
        if (glRes?.error) return { success: false, message: `Lỗi ghi sổ tất toán 131-KL: ${glRes.error}` };
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [entry, ...(Array.isArray(prev) ? prev : [])]);
      }

      await saveVoucherToVault(
        {
          voucher_no: voucherNo,
          voucher_type: 'NVK',
          voucher_date: entryDate,
          station_id: 'ALL',
          partner_name: 'Khách lẻ vãng lai trạm',
          reason: isDebit131KL
            ? `Tất toán chênh lệch làm tròn hóa đơn M-Invoice vs Ca M16 tháng ${monthKey} (Ghi nhận Nợ 811 - Chỉ tiêu B4)`
            : `Tất toán chênh lệch làm tròn tiền nộp thừa tháng ${monthKey} (Ghi nhận Có 711)`,
          debit_account: isDebit131KL ? '811' : '131-KL',
          credit_account: isDebit131KL ? '131-KL' : '711',
          amount: diffAmt,
          amount_in_words: numberToVietnameseWords(diffAmt),
          attached_docs_count: 1,
          attached_docs_note: 'Bảng đối chiếu tổng hợp 131-KL cuối tháng',
          is_non_deductible_b4: isDebit131KL,
          doc_status: 'POSTED',
        },
        currentUser || userProfile
      );

      const roundingAlertCfg = safeSystemConfig?.accountingTax?.roundingAlertConfig || {};
      const roundingRisk = analyze131KLRoundingRisk({
        monthEntries,
        stations,
        maxMonthlyRepeatCountPerStation: Number(roundingAlertCfg.maxMonthlyRepeatCountPerStation ?? 3),
        maxRevenueRatioPct: Number(roundingAlertCfg.maxRevenueRatioPct ?? 0.05),
      });

      setMonthlyClosingSteps((prev) => ({
        ...(prev || {}),
        [monthKey]: {
          ...((prev || {})[monthKey] || {}),
          rounding_settled: true,
          rounding_amount: diffAmt,
          rounding_voucher: voucherNo,
          rounding_risk_alerts: roundingRisk.flaggedStations,
        },
      }));

      if (roundingRisk.hasAnyWarning) {
        logAuditEvent({
          action: 'ROUNDING_131KL_FREQUENCY_ALERT',
          action_name: `Cảnh báo tần suất lệch 131-KL kỳ ${monthKey}`,
          module: 'GeneralAccounting',
          doc_id: voucherNo,
          doc_name: `Cảnh báo rủi ro hóa đơn từng lần bán (${roundingRisk.flaggedStations.length} trạm)`,
          details: roundingRisk.flaggedStations.map((f) => f.warningText).join(' | '),
        });
      }

      return {
        success: true,
        message: roundingRisk.hasAnyWarning
          ? `Đã tất toán lệch 131-KL (${diffAmt.toLocaleString('vi-VN')} đ) qua ${voucherNo}. CẢNH BÁO: ${roundingRisk.flaggedStations.map((f) => f.warningText).join('; ')}`
          : `Đã tất toán lệch làm tròn 131-KL tháng ${monthKey} (${diffAmt.toLocaleString('vi-VN')} đ) qua chứng từ ${voucherNo}!`,
        voucherNo,
        entry,
        roundingRisk,
      };
    },
    [allJournalEntries, stations, safeSystemConfig, userProfile, saveVoucherToVault, setManualJournalEntries, setMonthlyClosingSteps, logAuditEvent]
  );

  // 3c. Trích trước lãi vay ngân hàng cuối tháng (Nợ 635 / Có 335) (NOTE 2)
  const accrueLoanInterest = useCallback(
    async (monthKey = '2026-11', currentUser = null) => {
      const userRole = currentUser?.role_code || userProfile?.role_code;
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(userRole)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền Trích trước lãi vay!' };
      }

      const activeLoans = (Array.isArray(bankLoans) ? bankLoans : []).filter(
        (l) => l.status === 'ACTIVE' && Number(l.principal_amount || 0) > 0
      );

      if (activeLoans.length === 0) {
        return { success: false, message: 'Không có khế ước vay nào đang hoạt động để trích trước lãi!' };
      }

      let totalInterest = 0;
      activeLoans.forEach((loan) => {
        const principal = Number(loan.principal_amount || 0);
        const rate = Number(loan.interest_rate_yearly || 6.8);
        const monthlyInterest = Math.round(principal * (rate / 100 / 12));
        totalInterest += monthlyInterest;
      });

      if (totalInterest <= 0) {
        return { success: false, message: 'Số tiền trích trước lãi vay bằng 0.' };
      }

      const voucherNo = `PKT-LAI-${monthKey.replace('-', '')}`;
      const entryDate = getLastDayOfMonth(monthKey);

      const entry = {
        id: `je-accrue-interest-${monthKey}-${Date.now()}`,
        entry_date: entryDate,
        voucher_no: voucherNo,
        source_module: 'LOAN_INTEREST_ACCRUAL',
        source_ref_id: voucherNo,
        station_code: 'TOAN_CTY',
        description: `Trích trước chi phí lãi vay ngân hàng kỳ tháng ${monthKey} (Nợ 635 / Có 335)`,
        debit_account: '635',
        credit_account: '335',
        amount: totalInterest,
        partner_id: 'NGAN-HANG',
        partner_name: 'Ngân hàng cho vay (ACB / SHINHAN)',
        is_auto: true,
        doc_status: 'POSTED',
        created_by: currentUser?.full_name || userProfile?.full_name || 'Kế toán tổng hợp',
        created_at: new Date().toISOString(),
      };

      if (isSupabaseMode()) {
        const glRes = await postPeriodOrAdjustmentVoucherRemote({
          voucherType: 'PKT',
          voucherDate: entryDate,
          description: entry.description,
          isAuto: true,
          sourceModule: 'LOAN_INTEREST_ACCRUAL',
          idempotencyKey: `accrue-int:${monthKey}:${voucherNo}`,
          stations,
          partners,
          lines: [{ debit_account: '635', credit_account: '335', amount: totalInterest, description: entry.description }],
        });
        if (glRes?.error) return { success: false, message: `Lỗi ghi sổ trích trước lãi vay: ${glRes.error}` };
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [entry, ...(Array.isArray(prev) ? prev : [])]);
      }

      await saveVoucherToVault(
        {
          voucher_no: voucherNo,
          voucher_type: 'PKT',
          voucher_date: entryDate,
          station_id: 'ALL',
          partner_name: 'Ngân hàng tài trợ vốn',
          reason: `Trích trước chi phí lãi vay vốn lưu động kỳ tháng ${monthKey}`,
          debit_account: '635',
          credit_account: '335',
          amount: totalInterest,
          amount_in_words: numberToVietnameseWords(totalInterest),
          attached_docs_count: activeLoans.length,
          attached_docs_note: 'Bảng tính trích trước lãi vay theo từng khế ước',
          doc_status: 'POSTED',
        },
        currentUser || userProfile
      );

      return {
        success: true,
        message: `Đã trích trước lãi vay tháng ${monthKey} (${totalInterest.toLocaleString('vi-VN')} đ) qua chứng từ ${voucherNo}!`,
        voucherNo,
        totalInterest,
      };
    },
    [bankLoans, userProfile, saveVoucherToVault, setManualJournalEntries]
  );

  // 3d. Kết chuyển Lợi nhuận đầu năm mới (4212 → 4211) (NOTE 3)
  const carryOverYearEndPnL = useCallback(
    async (year, currentUser = null) => {
      const yr = Number(year);
      if (!Number.isInteger(yr) || yr < 2000 || yr > 2100) {
        return { success: false, errorCode: 'MISSING_FISCAL_YEAR', message: 'Bắt buộc truyền năm tài chính hợp lệ để kết chuyển 4212 → 4211!' };
      }
      const userRole = currentUser?.role_code || userProfile?.role_code;
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(userRole)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền Kết chuyển lợi nhuận đầu năm!' };
      }

      const voucherNo = `PKT-KC-4212-${yr}`;
      const entryDate = `${yr}-01-01`;
      if (isPeriodLocked(entryDate)) {
        return { success: false, errorCode: 'PERIOD_LOCKED', message: `Ngày ${entryDate} thuộc kỳ đã khóa sổ — cấm kết chuyển đầu năm!` };
      }
      const alreadyDone = (allJournalEntries || []).some(
        (e) => !e.is_cancelled && e.voucher_no === voucherNo
      );
      if (alreadyDone) {
        return { success: true, alreadyPosted: true, idempotent: true, voucherNo, message: `Đã kết chuyển 4212 đầu năm ${yr} trước đó (${voucherNo}).` };
      }

      const accountsList = openingBalances?.accounts || devSeeds?.INITIAL_OPENING_BALANCES?.accounts || [];
      const base4212 =
        Number(accountsList.find((a) => a.account_code === '4212')?.opening_credit || 0) -
        Number(accountsList.find((a) => a.account_code === '4212')?.opening_debit || 0);

      const allEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
      let dr4212 = 0;
      let cr4212 = 0;
      allEntries.forEach((e) => {
        if (!e || e.doc_status === 'CANCELLED' || e.is_cancelled) return;
        const eDate = e.entry_date || e.date;
        if (eDate < entryDate) {
          if (e.debit_account === '4212') dr4212 += Number(e.amount || 0);
          if (e.credit_account === '4212') cr4212 += Number(e.amount || 0);
        }
      });

      const net4212 = base4212 + (cr4212 - dr4212); // > 0: Lãi; < 0: Lỗ

      if (net4212 === 0) {
        return { success: false, message: `Tài khoản 4212 đầu năm ${year} không có số dư để kết chuyển!` };
      }

      const isProfit = net4212 > 0;
      const amt = Math.abs(net4212);

      const entry = {
        id: `je-kc-4212-${year}-${Date.now()}`,
        entry_date: entryDate,
        voucher_no: voucherNo,
        source_module: 'YEAR_START_TRANSFER',
        source_ref_id: voucherNo,
        station_code: 'TOAN_CTY',
        description: isProfit
          ? `Kết chuyển Lợi nhuận sau thuế chưa phân phối năm trước sang Lợi nhuận lũy kế các năm trước (Nợ 4212 / Có 4211)`
          : `Kết chuyển Lỗ lũy kế năm trước (Nợ 4211 / Có 4212)`,
        debit_account: isProfit ? '4212' : '4211',
        credit_account: isProfit ? '4211' : '4212',
        amount: amt,
        is_auto: true,
        doc_status: 'POSTED',
        created_by: currentUser?.full_name || userProfile?.full_name || 'Kế toán tổng hợp',
        created_at: new Date().toISOString(),
      };

      if (isSupabaseMode()) {
        const rpcRes = await postManualVoucherBundleRemote({
          voucherType: 'KHC',
          voucherDate: entryDate,
          description: entry.description,
          isAuto: true,
          sourceModule: 'YEAR_START_TRANSFER',
          sourceRefId: voucherNo,
          idempotencyKey: `kc-4212:${userProfile?.company_id || 'co'}:${yr}`,
          lines: [entry],
          stations,
          partners,
          b2bCustomers: rawCustomers,
        });
        if (rpcRes?.error) {
          return { success: false, message: rpcRes.error };
        }
        await refreshAccountingPeriod({ silent: true });
        const dbVoucherNo = rpcRes?.data?.voucher_no || voucherNo;
        return {
          success: true,
          message: `Đã kết chuyển thành công số dư 4212 đầu năm ${yr} (${amt.toLocaleString('vi-VN')} đ) sang 4211 qua chứng từ ${dbVoucherNo}!`,
          voucherNo: dbVoucherNo,
          entry,
        };
      }

      setManualJournalEntries((prev) => [entry, ...(Array.isArray(prev) ? prev : [])]);

      await saveVoucherToVault(
        {
          voucher_no: voucherNo,
          voucher_type: 'PKT',
          voucher_date: entryDate,
          station_id: 'ALL',
          partner_name: 'Toàn Công Ty',
          reason: `Kết chuyển số dư TK 4212 đầu năm tài chính ${year}`,
          debit_account: isProfit ? '4212' : '4211',
          credit_account: isProfit ? '4211' : '4212',
          amount: amt,
          amount_in_words: numberToVietnameseWords(amt),
          attached_docs_count: 1,
          attached_docs_note: 'Báo cáo tài chính năm trước đã kiểm toán / khóa sổ',
          doc_status: 'POSTED',
        },
        currentUser || userProfile
      );

      return {
        success: true,
        message: `Đã kết chuyển thành công số dư 4212 đầu năm ${year} (${amt.toLocaleString('vi-VN')} đ) sang 4211 qua chứng từ ${voucherNo}!`,
        voucherNo,
        entry,
      };
    },
    [allJournalEntries, openingBalances, userProfile, saveVoucherToVault, setManualJournalEntries, stations, partners, rawCustomers, refreshAccountingPeriod]
  );

  // 4. Tính toán Chiết khấu Sản lượng Tháng B2B (TK 5211)
  const calculateB2BVolumeDiscounts = useCallback(
    (periodMonth = '2026-11') => {
      const customers = Array.isArray(creditCustomers) ? creditCustomers : [];
      const results = [];

      const allInvs = Array.isArray(salesInvoices) ? salesInvoices : [];
      const monthInvs = allInvs.filter(
        (inv) => (inv.invoice_date || '').startsWith(periodMonth) && inv.classification === 'B2B_CREDIT'
      );

      const allTxs = Array.isArray(creditTransactions) ? creditTransactions : [];
      const monthTxs = allTxs.filter(
        (tx) =>
          (tx.tx_date || '').startsWith(periodMonth) &&
          (tx.tx_type === 'FUEL_PICKUP' || tx.tx_type === 'DELIVERY')
      );

      customers.forEach((cust) => {
        const policy = cust.discount_policy;
        let totalLiters = 0;

        monthInvs
          .filter(
            (inv) =>
              (inv.matched_customer_id != null && String(inv.matched_customer_id) === String(cust.id)) ||
              (inv.buyer_tax_code && cust.tax_code && inv.buyer_tax_code === cust.tax_code)
          )
          .forEach((inv) => {
            (inv.lines || []).forEach((l) => {
              totalLiters += Number(l.quantity || 0);
            });
          });

        if (totalLiters === 0) {
          monthTxs
            .filter((tx) => tx.customer_id != null && String(tx.customer_id) === String(cust.id))
            .forEach((tx) => {
              totalLiters += Number(tx.volume_liters || 0);
            });
        }

        let applicableTier = null;
        let discountRate = 0;
        if (policy && policy.discount_enabled && Array.isArray(policy.tiers)) {
          const sortedTiers = [...policy.tiers].sort((a, b) => b.min_liters - a.min_liters);
          applicableTier = sortedTiers.find((t) => totalLiters >= t.min_liters) || null;
          if (applicableTier) {
            discountRate = Number(applicableTier.vnd_per_liter || 0);
          }
        }

        const preTaxDiscount = Math.round(totalLiters * discountRate);
        const vatDiscount = Math.round(preTaxDiscount * 0.1);
        const totalDiscount = preTaxDiscount + vatDiscount;

        results.push({
          customer: cust,
          customerId: cust.id,
          customerCode: cust.customer_code,
          companyName: cust.company_name,
          taxCode: cust.tax_code,
          discountEnabled: !!policy?.discount_enabled,
          tiers: policy?.tiers || [],
          totalLiters,
          applicableTier,
          discountRate,
          preTaxDiscount,
          vatDiscount,
          totalDiscount,
          periodMonth,
        });
      });

      return results;
    },
    [creditCustomers, salesInvoices, creditTransactions]
  );

  // 5. Ghi sổ Chiết khấu Sản lượng B2B (TK 5211)
  const postB2BVolumeDiscount = useCallback(
    async (
      {
        customerId,
        periodMonth = '2026-11',
        liters,
        discountRate,
        preTaxDiscount,
        vatDiscount,
        totalDiscount,
      },
      currentUser
    ) => {
      const role = currentUser?.role_code || userProfile?.role_code;
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền Ghi sổ Chiết khấu 5211!' };
      }
      const cust = (Array.isArray(creditCustomers) ? creditCustomers : []).find(
        (c) => Number(c.id) === Number(customerId)
      );
      if (!cust) return { success: false, message: 'Không tìm thấy khách hàng!' };

      const voucherNo = `CK-5211-${periodMonth.replace('-', '')}-${cust.customer_code}`;
      const entryDate = getLastDayOfMonth(periodMonth);

      const newEntries = [];
      if (preTaxDiscount > 0) {
        newEntries.push({
          id: `je-ck-5211-${Date.now()}-1`,
          entry_date: entryDate,
          voucher_no: voucherNo,
          source_module: 'Chiết khấu Sản lượng B2B',
          station_code: 'TOAN_CTY',
          description: `Chiết khấu thương mại sản lượng tháng ${periodMonth} cho ${cust.company_name} (${liters.toLocaleString('vi-VN')} L x ${discountRate} đ/L)`,
          debit_account: '5211',
          credit_account: '131',
          amount: preTaxDiscount,
          partner_id: cust.customer_code,
          partner_name: cust.company_name,
          customer_id: cust.id,
          is_auto: true,
          doc_status: 'POSTED',
        });
      }

      if (vatDiscount > 0) {
        newEntries.push({
          id: `je-ck-5211-${Date.now()}-2`,
          entry_date: entryDate,
          voucher_no: voucherNo,
          source_module: 'Chiết khấu Sản lượng B2B',
          station_code: 'TOAN_CTY',
          description: `Giảm thuế GTGT đầu ra theo Chiết khấu thương mại tháng ${periodMonth} - ${cust.company_name}`,
          debit_account: '33311',
          credit_account: '131',
          amount: vatDiscount,
          partner_id: cust.customer_code,
          partner_name: cust.company_name,
          customer_id: cust.id,
          is_auto: true,
          doc_status: 'POSTED',
        });
      }

      const newTx = computeTransactionRecord({
        id: Date.now() + 888,
        customer_id: cust.id,
        customer_code: cust.customer_code,
        company_name: cust.company_name,
        station_id: 1,
        station_code: 'HSP-CH01',
        seller_name: currentUser?.full_name || userProfile?.full_name || 'Kế toán Công nợ',
        receiver_name: cust.company_name,
        tx_type: 'PAYMENT',
        fuel_type: '-',
        volume_liters: 0,
        unit_price: 0,
        amount: -Number(totalDiscount),
        vehicle_plate: '-',
        voucher_code: voucherNo,
        invoice_code: voucherNo,
        recorded_by_name: currentUser?.full_name || userProfile?.full_name || 'Kế toán Công nợ',
        tx_date: entryDate,
        note: `Chiết khấu thương mại theo sản lượng kỳ đối chiếu tháng ${periodMonth} (${liters.toLocaleString('vi-VN')} L x ${discountRate} đ/L)`,
      });

      if (isSupabaseMode()) {
        const glRes = await postPeriodOrAdjustmentVoucherRemote({
          voucherType: 'NVK',
          voucherDate: entryDate,
          description: `Chiết khấu thương mại sản lượng tháng ${periodMonth}`,
          partnerId: cust.id,
          partnerName: cust.company_name,
          isAuto: true,
          sourceModule: 'B2B_VOLUME_DISCOUNT',
          idempotencyKey: `b2b-disc:${cust.id}:${periodMonth}:${voucherNo}`,
          stations,
          partners,
          b2bCustomers: rawCustomers,
          lines: newEntries.map((ne) => ({
            debit_account: ne.debit_account,
            credit_account: ne.credit_account,
            amount: ne.amount,
            description: ne.description,
            partner_id: cust.id,
            partner_name: cust.company_name,
          })),
        });
        if (glRes?.error) return { success: false, message: `Lỗi ghi sổ chiết khấu thương mại: ${glRes.error}` };
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [...newEntries, ...(Array.isArray(prev) ? prev : [])]);
      }
      setCreditTransactions((prev) => [newTx, ...(Array.isArray(prev) ? prev : [])]);

      return {
        success: true,
        message: `Đã ghi sổ Chiết khấu thương mại ${voucherNo} (Nợ 5211 / Nợ 33311 / Có 131: ${totalDiscount.toLocaleString('vi-VN')} đ)!`,
        voucherNo,
      };
    },
    [creditCustomers, userProfile, setManualJournalEntries, setCreditTransactions]
  );

  // 6. Nhập hàng Dầu nhớt & Hàng phụ trợ (TK 1561)
  const importAncillaryGoods = useCallback(
    async (
      {
        station_id,
        station_code,
        lube_code,
        lube_name,
        unit_name = 'Chai',
        qty,
        unit_cost,
        supplier_name = 'Tổng kho Petrolimex',
        payment_account = '331',
      },
      currentUser
    ) => {
      const numQty = Number(qty || 0);
      const numCost = Number(unit_cost || 0);
      const totalAmount = numQty * numCost;
      if (numQty <= 0 || numCost <= 0) {
        return { success: false, message: 'Số lượng và đơn giá vốn phải lớn hơn 0!' };
      }

      const nextLubeList = Array.isArray(lubeInventory) ? [...lubeInventory] : [];
      const idx = nextLubeList.findIndex(
        (item) => sameStationId(item.station_id, station_id) && item.lube_code === lube_code
      );
      const matchedSt = (stations || []).find((s) => sameStationId(s.id, station_id));
      if (idx >= 0) {
        const current = nextLubeList[idx];
        const newImported = (Number(current.imported_qty) || 0) + numQty;
        const newClosing = (Number(current.opening_qty) || 0) + newImported - (Number(current.sold_qty) || 0);
        nextLubeList[idx] = {
          ...current,
          imported_qty: newImported,
          closing_qty: newClosing,
          unit_cost: numCost,
        };
      } else {
        nextLubeList.push({
          id: Date.now(),
          station_id,
          station_code: station_code || matchedSt?.station_code || '',
          lube_code,
          lube_name,
          unit_name,
          opening_qty: 0,
          imported_qty: numQty,
          sold_qty: 0,
          closing_qty: numQty,
          unit_cost: numCost,
          unit_price: Math.round(numCost * 1.3),
        });
      }
      setLubeInventory(nextLubeList);

      // Bút toán Nợ 1561 / Có 331 (hoặc 1111, 1121)
      const voucherNo = `PNK-LUBE-${Date.now().toString().slice(-6)}`;
      const entryDate = getTodayVN();
      const entry = {
        id: `je-lube-in-${Date.now()}`,
        entry_date: entryDate,
        voucher_no: voucherNo,
        source_module: 'Kho Dầu Nhớt & Phụ Trợ',
        station_code: station_code || matchedSt?.station_code || '',
        description: `Nhập kho phụ trợ: ${lube_name} (${numQty} ${unit_name} x ${numCost.toLocaleString('vi-VN')} đ) - ${supplier_name}`,
        debit_account: '1561',
        credit_account: payment_account || '331',
        amount: totalAmount,
        partner_name: supplier_name,
        is_auto: true,
        doc_status: 'POSTED',
      };
      if (isSupabaseMode() && userProfile?.company_id) {
        const cfgRes = await patchSystemConfigExtraRemote({
          companyId: userProfile.company_id,
          patch: { lube_inventory: nextLubeList },
          userId: userProfile?.id || null,
        });
        if (cfgRes?.error) {
          return { success: false, message: `Lỗi lưu kho phụ trợ lên Supabase: ${cfgRes.error}` };
        }
        const glRes = await postManualVoucherBundleRemote({
          voucherType: 'NK',
          voucherDate: entryDate,
          description: entry.description,
          stationId: matchedSt?.id || null,
          partnerName: supplier_name,
          isAuto: true,
          sourceModule: entry.source_module,
          idempotencyKey: `lube-in:${voucherNo}`,
          stations,
          partners,
          lines: [
            {
              debit_account: entry.debit_account,
              credit_account: entry.credit_account,
              amount: totalAmount,
              description: entry.description,
              station_id: matchedSt?.id || null,
              partner_name: supplier_name,
            },
          ],
        });
        if (glRes?.error) {
          return { success: false, message: `Lỗi ghi bút toán nhập kho lên Supabase: ${glRes.error}` };
        }
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [entry, ...(Array.isArray(prev) ? prev : [])]);
      }

      return {
        success: true,
        message: `Đã nhập kho ${numQty} ${unit_name} ${lube_name}! Chứng từ: ${voucherNo}`,
        voucherNo,
      };
    },
    [lubeInventory, stations, userProfile?.company_id, userProfile?.id, setLubeInventory, setManualJournalEntries, refreshAccountingPeriod]
  );

  // 7. Bán lẻ Dầu nhớt & Phụ trợ tại trạm (Nợ 1111 / Có 5111 & Nợ 632 / Có 1561)
  const recordAncillarySale = useCallback(
    async ({ station_id, station_code, lube_code, qty, unit_price }, currentUser) => {
      const numQty = Number(qty || 0);
      if (numQty <= 0) return { success: false, message: 'Số lượng bán phải lớn hơn 0!' };

      const nextLubeList = Array.isArray(lubeInventory) ? [...lubeInventory] : [];
      const idx = nextLubeList.findIndex(
        (item) => sameStationId(item.station_id, station_id) && item.lube_code === lube_code
      );
      if (idx < 0) return { success: false, message: 'Không tìm thấy mặt hàng trong kho trạm!' };

      const itemFound = nextLubeList[idx];
      const newSold = (Number(itemFound.sold_qty) || 0) + numQty;
      const newClosing = (Number(itemFound.opening_qty) || 0) + (Number(itemFound.imported_qty) || 0) - newSold;
      nextLubeList[idx] = {
        ...itemFound,
        sold_qty: newSold,
        closing_qty: Math.max(0, newClosing),
      };
      setLubeInventory(nextLubeList);

      const price = Number(unit_price || itemFound.unit_price || 0);
      const cost = Number(itemFound.unit_cost || 0);
      const totalRev = numQty * price;
      const totalCost = numQty * cost;

      const voucherNo = `PXK-LUBE-${Date.now().toString().slice(-6)}`;
      const today = getTodayVN();
      const matchedSt = (stations || []).find((s) => sameStationId(s.id, station_id));
      const stCode = station_code || matchedSt?.station_code || '';

      const entries = [
        {
          id: `je-lube-rev-${Date.now()}-1`,
          entry_date: today,
          voucher_no: voucherNo,
          source_module: 'Bán lẻ Phụ trợ',
          station_code: stCode,
          description: `Doanh thu bán lẻ phụ trợ: ${itemFound.lube_name} (${numQty} ${itemFound.unit_name || 'chai'} x ${price.toLocaleString('vi-VN')} đ)`,
          debit_account: '1111',
          credit_account: '5111',
          amount: totalRev,
          is_auto: true,
          doc_status: 'POSTED',
        },
        {
          id: `je-lube-cogs-${Date.now()}-2`,
          entry_date: today,
          voucher_no: voucherNo,
          source_module: 'Bán lẻ Phụ trợ',
          station_code: stCode,
          description: `Giá vốn xuất kho phụ trợ: ${itemFound.lube_name} (${numQty} ${itemFound.unit_name || 'chai'} x ${cost.toLocaleString('vi-VN')} đ)`,
          debit_account: '632',
          credit_account: '1561',
          amount: totalCost,
          is_auto: true,
          doc_status: 'POSTED',
        },
      ];

      if (isSupabaseMode() && userProfile?.company_id) {
        const cfgRes = await patchSystemConfigExtraRemote({
          companyId: userProfile.company_id,
          patch: { lube_inventory: nextLubeList },
          userId: userProfile?.id || null,
        });
        if (cfgRes?.error) {
          return { success: false, message: `Lỗi cập nhật tồn kho phụ trợ: ${cfgRes.error}` };
        }
        const glRes = await postManualVoucherBundleRemote({
          voucherType: 'XK',
          voucherDate: today,
          description: `Xuất bán phụ trợ ${itemFound.lube_name} (${numQty} ${itemFound.unit_name || 'chai'})`,
          stationId: matchedSt?.id || null,
          isAuto: true,
          sourceModule: 'Bán lẻ Phụ trợ',
          idempotencyKey: `lube-out:${voucherNo}`,
          stations,
          partners,
          lines: entries
            .filter((e) => Number(e.amount || 0) > 0)
            .map((e) => ({
              debit_account: e.debit_account,
              credit_account: e.credit_account,
              amount: e.amount,
              description: e.description,
              station_id: matchedSt?.id || null,
            })),
        });
        if (glRes?.error) {
          return { success: false, message: `Lỗi ghi bút toán xuất bán phụ trợ: ${glRes.error}` };
        }
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [...entries, ...(Array.isArray(prev) ? prev : [])]);
      }

      return {
        success: true,
        message: `Đã xuất bán ${numQty} ${itemFound.unit_name || 'chai'} ${itemFound.lube_name}! Chứng từ: ${voucherNo}`,
        voucherNo,
      };
    },
    [lubeInventory, stations, userProfile?.company_id, userProfile?.id, setLubeInventory, setManualJournalEntries, refreshAccountingPeriod]
  );

  // Helper lấy thông tin & số liệu xem trước 4 bước chốt tháng
  const getMonthlyClosingStatus = useCallback(
    (monthKey = '2026-11') => {
      const monthSteps = (monthlyClosingSteps && monthlyClosingSteps[monthKey]) || {};

      // Bước 1: Tiền lương & BHXH & Thuế TNCN & Bồi thường (NOTE 4)
      let s1SalesSal = 0;
      let s1AdminSal = 0;
      let s1TotalPit = 0;
      let s1TotalComp = 0;
      const empList = Array.isArray(payrollRecords) ? payrollRecords : [];
      const insRates = safeSystemConfig?.payrollConfig?.insuranceRates || {};
      const empBhxh = Number(insRates.employee_bhxh ?? 8) / 100;
      const empBhyt = Number(insRates.employee_bhyt ?? 1.5) / 100;
      const empBhtn = Number(insRates.employee_bhtn ?? 1) / 100;
      const workerInsRate = empBhxh + empBhyt + empBhtn; // default 0.105 (10.5%)

      const orgBhxh = Number(insRates.employer_bhxh ?? 17.5) / 100;
      const orgBhyt = Number(insRates.employer_bhyt ?? 3) / 100;
      const orgBhtn = Number(insRates.employer_bhtn ?? 1) / 100;
      const orgKpcd = Number(insRates.employer_kpcd ?? 2) / 100;
      const orgInsRate = orgBhxh + orgBhyt + orgBhtn + orgKpcd; // default 0.235 (23.5%)

      const maxBhxhCap = Number(insRates.max_bhxh_cap ?? 46800000);

      const [pYear] = String(monthKey || '2026-11').split('-');
      const yearDeductions = safeSystemConfig?.payrollConfig?.pitDeductionsByYear?.[pYear] || (
        pYear === '2025'
          ? { personal: 11000000, dependent: 4400000 }
          : { personal: 15500000, dependent: 6200000 }
      );
      const personalDeduction = Number(
        safeSystemConfig?.payrollConfig?.pitDeductions?.personal ?? yearDeductions.personal
      );
      const dependentDeduction = Number(
        safeSystemConfig?.payrollConfig?.pitDeductions?.dependent ?? yearDeductions.dependent
      );

      empList.forEach((emp) => {
        const base = Number(emp.base_salary || 0);
        const meal = Number(emp.hazard_meal_allowance || 0);
        const comm = Number(emp.station_liters || 0) * Number(emp.commission_per_liter || 0);
        const gross = base + meal + comm;
        if (emp.expense_account === '642' || emp.department_code === 'VP') {
          s1AdminSal += gross;
        } else {
          s1SalesSal += gross;
        }
        const insBase = Math.min(base, maxBhxhCap);
        const empIns = Math.round(insBase * workerInsRate);
        const depCount = Number(emp.dependents_count || 0);
        const taxable = Math.max(0, gross - empIns - personalDeduction - (depCount * dependentDeduction));
        const pit = Number(emp.pit_tax) || (taxable > 0 ? calculateVietnamPIT2026(taxable) : 0);
        s1TotalPit += pit;
        s1TotalComp += Number(emp.compensation_deduction || 0);
      });

      const hasPayrollData = (s1SalesSal + s1AdminSal) > 0;
      const salesSalary = s1SalesSal;
      const adminSalary = s1AdminSal;
      const totalSalary = salesSalary + adminSalary;
      const salesInsOrg = Math.round(salesSalary * orgInsRate);
      const adminInsOrg = Math.round(adminSalary * orgInsRate);
      const workerIns = Math.round(totalSalary * workerInsRate);
      const s1Payroll = {
        hasPayrollData,
        salesSalary,
        adminSalary,
        totalSalary,
        salesInsOrg,
        adminInsOrg,
        workerIns,
        pitTax: s1TotalPit,
        compensationDeduction: s1TotalComp,
        totalAmount: totalSalary + salesInsOrg + adminInsOrg,
      };

      // Bước 2: Khấu hao TSCĐ (100% từ danh mục TSCĐ thật — KHÔNG fallback số giả 25tr)
      const deprPlan = computeDepreciationPlanForMonth(fixedAssets, monthKey);
      const s2Depr = {
        salesDepr: deprPlan.salesDepr,
        adminDepr: deprPlan.adminDepr,
        totalAmount: deprPlan.totalAmount,
        assetCount: deprPlan.assetCount,
      };

      // Bước 3: Phân bổ CCDC & Chi phí 242 (100% từ danh mục CCDC thật — KHÔNG fallback số giả 12.5tr)
      const allocPlan = computePrepaidAllocationPlanForMonth(prepaidTools, monthKey);
      const s3Alloc = {
        salesAlloc: allocPlan.salesAlloc,
        adminAlloc: allocPlan.adminAlloc,
        totalAmount: allocPlan.totalAmount,
        toolCount: allocPlan.toolCount,
      };

      // Bước 4: Khấu trừ thuế GTGT cuối tháng (tính cả số dư đầu kỳ 1331 / 33311 chuẩn đa kỳ)
      const { fromDate: vatFromDate, toDate: vatToDate } = getMonthDateRange(monthKey);
      const bal1331 = computeAccountBalance('1331', vatFromDate, vatToDate, openingBalances, allJournalEntries);
      const bal33311 = computeAccountBalance('33311', vatFromDate, vatToDate, openingBalances, allJournalEntries);
      const duNo1331 = Math.max(0, Number(bal1331?.closeDebit || 0) - Number(bal1331?.closeCredit || 0));
      const duCo33311 = Math.max(0, Number(bal33311?.closeCredit || 0) - Number(bal33311?.closeDebit || 0));

      const deductibleVat = Math.min(duNo1331, duCo33311);
      const payableVatRemaining = Math.max(0, duCo33311 - deductibleVat);
      const carriedForwardVat = Math.max(0, duNo1331 - deductibleVat);

      // Single Source of Truth: ưu tiên suy ra trạng thái đã ghi sổ từ chính Sổ cái (bền vững qua F5 trên Supabase)
      const resolveStepState = (stepKey) => {
        const dbMatch = findPostedClosingStepFromEntries(allJournalEntries, stepKey, monthKey);
        if (dbMatch) return dbMatch;
        const local = monthSteps[stepKey];
        if (!isSupabaseMode() && local?.status === 'POSTED') {
          return {
            isPosted: true,
            voucherNo: local.voucher_no || '',
            voucherId: local.voucher_id || null,
            postedAt: local.posted_at || null,
          };
        }
        return { isPosted: false, voucherNo: null, voucherId: null, postedAt: null };
      };

      const st1 = resolveStepState('STEP_1_SALARY');
      const st2 = resolveStepState('STEP_2_DEPRECIATION');
      const st3 = resolveStepState('STEP_3_ALLOCATION');
      const st4 = resolveStepState('STEP_4_VAT_DEDUCTION');

      return {
        monthKey,
        steps: {
          STEP_1_SALARY: {
            stepKey: 'STEP_1_SALARY',
            name: '1. Tiền lương & Trích nộp BHXH/BHYT/BHTN/KPCĐ',
            accounts: 'Nợ 641, 642 / Có 334; Nợ 641, 642 / Có 338; Nợ 334 / Có 338',
            data: s1Payroll,
            isPosted: st1.isPosted,
            voucherNo: st1.voucherNo,
            voucherId: st1.voucherId,
            postedAt: st1.postedAt,
          },
          STEP_2_DEPRECIATION: {
            stepKey: 'STEP_2_DEPRECIATION',
            name: '2. Trích Khấu hao Tài sản Cố định (TSCĐ)',
            accounts: 'Nợ 6414, 6424 / Có 2141, 2143',
            data: s2Depr,
            isPosted: st2.isPosted,
            voucherNo: st2.voucherNo,
            voucherId: st2.voucherId,
            postedAt: st2.postedAt,
          },
          STEP_3_ALLOCATION: {
            stepKey: 'STEP_3_ALLOCATION',
            name: '3. Phân bổ CCDC & Chi phí Trả trước (TK 242)',
            accounts: 'Nợ 6413, 6423 / Có 242',
            data: s3Alloc,
            isPosted: st3.isPosted,
            voucherNo: st3.voucherNo,
            voucherId: st3.voucherId,
            postedAt: st3.postedAt,
          },
          STEP_4_VAT_DEDUCTION: {
            stepKey: 'STEP_4_VAT_DEDUCTION',
            name: '4. Bút toán Khấu trừ Thuế GTGT Cuối tháng',
            accounts: 'Nợ 33311 / Có 1331',
            data: {
              duNo1331,
              duCo33311,
              deductibleVat,
              payableVatRemaining,
              carriedForwardVat,
            },
            isPosted: st4.isPosted,
            voucherNo: st4.voucherNo,
            voucherId: st4.voucherId,
            postedAt: st4.postedAt,
          },
        },
      };
    },
    [monthlyClosingSteps, allJournalEntries, openingBalances, payrollRecords, fixedAssets, prepaidTools, safeSystemConfig]
  );

  // Thực hiện 1 trong 4 bước chốt tháng
  const runMonthlyClosingStep = useCallback(
    async (stepKey, monthKey = '2026-11', options = {}, user) => {
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền thực hiện bước chốt sổ!' };
      }

      const lastDay = getLastDayOfMonth(monthKey);
      if (isPeriodLocked(lastDay)) {
        return { success: false, message: `Kỳ kế toán ${monthKey} đã bị khóa sổ!` };
      }

      const status = getMonthlyClosingStatus(monthKey);
      const stepInfo = status.steps[stepKey];
      if (!stepInfo) return { success: false, message: 'Bước chốt sổ không hợp lệ!' };
      if (stepInfo.isPosted) return { success: false, message: 'Bước này đã được ghi sổ trước đó!' };

      const voucherNo = generateVoucherNo('NVK', lastDay);
      const createdEntries = [];

      let stepAssetUpdates = [];
      let stepToolUpdates = [];
      let stepBundleDesc = `${stepInfo.name} kỳ ${monthKey}`;

      if (stepKey === 'STEP_1_SALARY') {
        const d = stepInfo.data;
        if (!d.hasPayrollData || (Number(d.salesSalary || 0) + Number(d.adminSalary || 0)) <= 0) {
          return {
            success: false,
            message: `Tháng ${monthKey} chưa có Bảng chấm công hoặc Bảng lương được tính trong phân hệ Nhân sự. Vui lòng hoàn tất tính lương trước khi đóng sổ!`,
          };
        }
        stepBundleDesc = `Hạch toán tiền lương & trích nộp BHXH/BHYT/BHTN/KPCĐ kỳ ${monthKey}`;

        const orgPctStr = ((Number(d.orgInsRate || 0.215)) * 100).toFixed(1).replace(/\.0$/, '');
        const workerPctStr = ((Number(d.workerInsRate || 0.105)) * 100).toFixed(1).replace(/\.0$/, '');

        createdEntries.push({
          id: `je-sal-641-${monthKey}-${Date.now()}`,
          entry_date: lastDay,
          voucher_no: voucherNo,
          source_module: 'PERIOD_CLOSE',
          source_ref_id: voucherNo,
          station_code: 'TOAN_CTY',
          description: `Chi phí lương nhân viên trạm bán lẻ xăng dầu tháng ${monthKey}`,
          debit_account: '641',
          credit_account: '334',
          amount: d.salesSalary,
          is_auto: true,
          doc_status: 'POSTED',
          created_by: user?.name || 'Kế toán',
          created_at: new Date().toISOString(),
        });
        createdEntries.push({
          id: `je-sal-642-${monthKey}-${Date.now() + 1}`,
          entry_date: lastDay,
          voucher_no: voucherNo,
          source_module: 'PERIOD_CLOSE',
          source_ref_id: voucherNo,
          station_code: 'VP',
          description: `Chi phí lương nhân viên khối văn phòng & quản lý tháng ${monthKey}`,
          debit_account: '642',
          credit_account: '334',
          amount: d.adminSalary,
          is_auto: true,
          doc_status: 'POSTED',
          created_by: user?.name || 'Kế toán',
          created_at: new Date().toISOString(),
        });
        createdEntries.push({
          id: `je-ins-641-${monthKey}-${Date.now() + 2}`,
          entry_date: lastDay,
          voucher_no: voucherNo,
          source_module: 'PERIOD_CLOSE',
          source_ref_id: voucherNo,
          station_code: 'TOAN_CTY',
          description: `Trích BHXH, BHYT, BHTN, KPCĐ phần DN chịu NV bán lẻ tháng ${monthKey} (${orgPctStr}%)`,
          debit_account: '641',
          credit_account: '338',
          amount: d.salesInsOrg,
          is_auto: true,
          doc_status: 'POSTED',
          created_by: user?.name || 'Kế toán',
          created_at: new Date().toISOString(),
        });
        createdEntries.push({
          id: `je-ins-642-${monthKey}-${Date.now() + 3}`,
          entry_date: lastDay,
          voucher_no: voucherNo,
          source_module: 'PERIOD_CLOSE',
          source_ref_id: voucherNo,
          station_code: 'VP',
          description: `Trích BHXH, BHYT, BHTN, KPCĐ phần DN chịu NV văn phòng tháng ${monthKey} (${orgPctStr}%)`,
          debit_account: '642',
          credit_account: '338',
          amount: d.adminInsOrg,
          is_auto: true,
          doc_status: 'POSTED',
          created_by: user?.name || 'Kế toán',
          created_at: new Date().toISOString(),
        });
        createdEntries.push({
          id: `je-ins-334-${monthKey}-${Date.now() + 4}`,
          entry_date: lastDay,
          voucher_no: voucherNo,
          source_module: 'PERIOD_CLOSE',
          source_ref_id: voucherNo,
          station_code: 'TOAN_CTY',
          description: `Khấu trừ BHXH, BHYT, BHTN vào lương người lao động tháng ${monthKey} (${workerPctStr}%)`,
          debit_account: '334',
          credit_account: '338',
          amount: d.workerIns,
          is_auto: true,
          doc_status: 'POSTED',
          created_by: user?.name || 'Kế toán',
          created_at: new Date().toISOString(),
        });

        if (d.pitTax && d.pitTax > 0) {
          createdEntries.push({
            id: `je-pit-334-${monthKey}-${Date.now() + 5}`,
            entry_date: lastDay,
            voucher_no: voucherNo,
            source_module: 'PERIOD_CLOSE',
            source_ref_id: voucherNo,
            station_code: 'TOAN_CTY',
            description: `Khấu trừ thuế thu nhập cá nhân (TNCN) vào lương tháng ${monthKey} (TK 334/3335)`,
            debit_account: '334',
            credit_account: '3335',
            amount: d.pitTax,
            is_auto: true,
            doc_status: 'POSTED',
            created_by: user?.name || 'Kế toán',
            created_at: new Date().toISOString(),
          });
        }
        if (d.compensationDeduction && d.compensationDeduction > 0) {
          createdEntries.push({
            id: `je-comp-334-${monthKey}-${Date.now() + 6}`,
            entry_date: lastDay,
            voucher_no: voucherNo,
            source_module: 'PERIOD_CLOSE',
            source_ref_id: voucherNo,
            station_code: 'TOAN_CTY',
            description: `Khấu trừ bồi thường hao hụt/hụt két vào lương nhân viên tháng ${monthKey} (TK 334/1388)`,
            debit_account: '334',
            credit_account: '1388',
            amount: d.compensationDeduction,
            is_auto: true,
            doc_status: 'POSTED',
            created_by: user?.name || 'Kế toán',
            created_at: new Date().toISOString(),
          });
        }

        if (!isSupabaseMode()) {
          await saveVoucherToVault({
            voucher_no: voucherNo,
            voucher_type: 'NVK',
            voucher_date: lastDay,
            station_id: 'ALL',
            partner_name: 'Toàn thể Cán bộ Nhân viên Hà Sơn Petro',
            reason: `Trích hạch toán tiền lương và các khoản trích nộp theo lương tháng ${monthKey}`,
            debit_account: '641, 642, 334',
            credit_account: '334, 338, 3335, 1388',
            amount: d.totalAmount,
            amount_in_words: numberToVietnameseWords(d.totalAmount),
            attached_docs_count: 1,
            attached_docs_note: `Bảng thanh toán lương & trích BHXH tháng ${monthKey}`,
            doc_status: 'POSTED',
          }, user);
        }
      } else if (stepKey === 'STEP_2_DEPRECIATION') {
        const deprPlan = computeDepreciationPlanForMonth(fixedAssets, monthKey);
        if (deprPlan.totalAmount <= 0 || deprPlan.lines.length === 0) {
          return {
            success: false,
            message: `Tháng ${monthKey} chưa có Tài sản cố định nào đang trích khấu hao (số tiền = 0 đ). Hãy khai báo TSCĐ tại Nhật ký & NVK → TSCĐ & CCDC (211/242) trước khi ghi sổ.`,
          };
        }
        stepAssetUpdates = deprPlan.assetUpdates;
        stepBundleDesc = `Trích khấu hao TSCĐ kỳ tháng ${monthKey} (${deprPlan.assetCount} tài sản)`;

        deprPlan.lines.forEach((ln, idx) => {
          createdEntries.push({
            id: `je-depr-${ln.station_code}-${ln.debit_account}-${monthKey}-${idx}-${Date.now()}`,
            entry_date: lastDay,
            voucher_no: voucherNo,
            source_module: 'PERIOD_CLOSE_DEPRECIATION',
            source_ref_id: `STEP_2_DEPRECIATION:${monthKey}`,
            station_code: ln.station_code,
            station_id: ln.station_id,
            description: ln.description,
            debit_account: ln.debit_account,
            credit_account: ln.credit_account,
            amount: ln.amount,
            is_auto: true,
            doc_status: 'POSTED',
            created_by: user?.name || 'Kế toán',
            created_at: new Date().toISOString(),
          });
        });

        if (!isSupabaseMode()) {
          const activeIds = deprPlan.assetUpdates.map((u) => u.id);
          setFixedAssets((prev) =>
            (Array.isArray(prev) ? prev : []).map((a) => {
              if (activeIds.includes(a.id)) {
                const pm = Array.isArray(a.posted_months) ? a.posted_months : [];
                if (!pm.includes(monthKey)) {
                  return { ...a, posted_months: [...pm, monthKey] };
                }
              }
              return a;
            })
          );
          await saveVoucherToVault({
            voucher_no: voucherNo,
            voucher_type: 'NVK',
            voucher_date: lastDay,
            station_id: 'ALL',
            partner_name: 'Bộ phận Quản lý Tài sản Cố định',
            reason: stepBundleDesc,
            debit_account: '6414, 6424',
            credit_account: '2141',
            amount: deprPlan.totalAmount,
            amount_in_words: numberToVietnameseWords(deprPlan.totalAmount),
            attached_docs_count: 1,
            attached_docs_note: `Bảng tính & phân bổ khấu hao TSCĐ tháng ${monthKey}`,
            doc_status: 'POSTED',
          }, user);
        }
      } else if (stepKey === 'STEP_3_ALLOCATION') {
        const allocPlan = computePrepaidAllocationPlanForMonth(prepaidTools, monthKey);
        if (allocPlan.totalAmount <= 0 || allocPlan.lines.length === 0) {
          return {
            success: false,
            message: `Tháng ${monthKey} chưa có CCDC hoặc Chi phí trả trước (TK 242) nào còn giá trị phân bổ (số tiền = 0 đ). Hãy khai báo tại Nhật ký & NVK → TSCĐ & CCDC (211/242) trước khi ghi sổ.`,
          };
        }
        stepToolUpdates = allocPlan.toolUpdates;
        stepBundleDesc = `Phân bổ CCDC & Chi phí trả trước (TK 242) kỳ tháng ${monthKey} (${allocPlan.toolCount} khoản mục)`;

        allocPlan.lines.forEach((ln, idx) => {
          createdEntries.push({
            id: `je-alloc-${ln.station_code}-${ln.debit_account}-${monthKey}-${idx}-${Date.now()}`,
            entry_date: lastDay,
            voucher_no: voucherNo,
            source_module: 'PERIOD_CLOSE_ALLOCATION',
            source_ref_id: `STEP_3_ALLOCATION:${monthKey}`,
            station_code: ln.station_code,
            station_id: ln.station_id,
            description: ln.description,
            debit_account: ln.debit_account,
            credit_account: '242',
            amount: ln.amount,
            is_auto: true,
            doc_status: 'POSTED',
            created_by: user?.name || 'Kế toán',
            created_at: new Date().toISOString(),
          });
        });

        if (!isSupabaseMode()) {
          const activeIds = allocPlan.toolUpdates.map((u) => u.id);
          setPrepaidTools((prev) =>
            (Array.isArray(prev) ? prev : []).map((c) => {
              if (activeIds.includes(c.id)) {
                const pm = Array.isArray(c.posted_months) ? c.posted_months : [];
                if (!pm.includes(monthKey)) {
                  return { ...c, posted_months: [...pm, monthKey] };
                }
              }
              return c;
            })
          );
          await saveVoucherToVault({
            voucher_no: voucherNo,
            voucher_type: 'NVK',
            voucher_date: lastDay,
            station_id: 'ALL',
            partner_name: 'Bộ phận Quản lý Chi phí Trả trước & CCDC',
            reason: stepBundleDesc,
            debit_account: '6413, 6423',
            credit_account: '242',
            amount: allocPlan.totalAmount,
            amount_in_words: numberToVietnameseWords(allocPlan.totalAmount),
            attached_docs_count: 1,
            attached_docs_note: `Bảng phân bổ chi phí trả trước dài hạn (TK 242) tháng ${monthKey}`,
            doc_status: 'POSTED',
          }, user);
        }
      } else if (stepKey === 'STEP_4_VAT_DEDUCTION') {
        const d = stepInfo.data;
        if (d.deductibleVat <= 0) {
          return { success: false, message: 'Số thuế GTGT được khấu trừ bằng 0 (không có số dư để bù trừ)!' };
        }
        stepBundleDesc = `Khấu trừ thuế GTGT đầu vào & đầu ra cuối kỳ tháng ${monthKey} (Nợ 33311 / Có 1331)`;
        createdEntries.push({
          id: `je-vat-deduct-${monthKey}-${Date.now()}`,
          entry_date: lastDay,
          voucher_no: voucherNo,
          source_module: 'PERIOD_CLOSE_VAT',
          source_ref_id: `STEP_4_VAT_DEDUCTION:${monthKey}`,
          station_code: 'TOAN_CTY',
          description: `Bút toán khấu trừ thuế GTGT cuối kỳ tháng ${monthKey} (Nợ 33311 / Có 1331)`,
          debit_account: '33311',
          credit_account: '1331',
          amount: d.deductibleVat,
          is_auto: true,
          doc_status: 'POSTED',
          created_by: user?.name || 'Kế toán',
          created_at: new Date().toISOString(),
        });

        if (!isSupabaseMode()) {
          await saveVoucherToVault({
            voucher_no: voucherNo,
            voucher_type: 'NVK',
            voucher_date: lastDay,
            station_id: 'ALL',
            partner_name: 'Cục Thuế',
            reason: stepBundleDesc,
            debit_account: '33311',
            credit_account: '1331',
            amount: d.deductibleVat,
            amount_in_words: numberToVietnameseWords(d.deductibleVat),
            attached_docs_count: 1,
            attached_docs_note: `Bảng tổng hợp đối soát thuế GTGT Mua vào (1331) vs Bán ra (33311)`,
            doc_status: 'POSTED',
          }, user);
        }
      }

      if (isSupabaseMode()) {
        // Nếu trước đó đã từng ghi đảo bước này trong tháng, dùng suffix mới để RPC không bị replay voucher đã đảo
        const priorReversals = (allJournalEntries || []).filter(
          (e) => e.is_reversed && String(e.source_ref_id || '') === `${stepKey}:${monthKey}`
        ).length;
        const remoteRes = await postMonthlyClosingStepRemote({
          stepKey,
          monthKey,
          lastDay,
          description: stepBundleDesc,
          entries: createdEntries,
          stations,
          partners,
          b2bCustomers: rawCustomers,
          companyId: userProfile?.company_id || '',
          assetUpdates: stepAssetUpdates,
          toolUpdates: stepToolUpdates,
          attemptSuffix: priorReversals > 0 ? `r${priorReversals + 1}` : '',
        });
        if (!remoteRes.success) {
          return { success: false, message: remoteRes.message || 'Lỗi ghi sổ bước chốt tháng lên Supabase.' };
        }
        await refreshAccountingPeriod({ silent: true });
        logAuditEvent({
          action: 'RUN_MONTHLY_CLOSING_STEP',
          action_name: `Chốt sổ bước: ${stepInfo.name}`,
          module: 'GeneralAccounting',
          user_id: user?.id || 'ACCOUNTANT',
          user_name: user?.name || 'Kế toán',
          user_role: user?.role_code || 'ACCOUNTANT',
          doc_id: remoteRes.voucherNo || voucherNo,
          doc_name: `${stepInfo.name} kỳ ${monthKey}`,
          new_values: { stepKey, voucherNo: remoteRes.voucherNo, voucherId: remoteRes.voucherId },
        });
        return { success: true, voucherNo: remoteRes.voucherNo || voucherNo };
      }

      setManualJournalEntries((prev) => [...createdEntries, ...(Array.isArray(prev) ? prev : [])]);

      setMonthlyClosingSteps((prev) => ({
        ...prev,
        [monthKey]: {
          ...(prev?.[monthKey] || {}),
          [stepKey]: {
            status: 'POSTED',
            voucher_no: voucherNo,
            posted_at: new Date().toISOString(),
            amount: stepKey === 'STEP_4_VAT_DEDUCTION' ? stepInfo.data.deductibleVat : stepInfo.data.totalAmount,
          },
        },
      }));

      logAuditEvent({
        action: 'RUN_MONTHLY_CLOSING_STEP',
        action_name: `Chốt sổ bước: ${stepInfo.name}`,
        module: 'GeneralAccounting',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || 'Kế toán',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: voucherNo,
        doc_name: `${stepInfo.name} kỳ ${monthKey}`,
        new_values: { stepKey, voucherNo, data: stepInfo.data },
      });

      return { success: true, voucherNo };
    },
    [isPeriodLocked, getMonthlyClosingStatus, generateVoucherNo, saveVoucherToVault, setManualJournalEntries, setMonthlyClosingSteps, logAuditEvent, numberToVietnameseWords, fixedAssets, prepaidTools, allJournalEntries, stations, partners, rawCustomers, userProfile?.company_id, refreshAccountingPeriod]
  );

  // Hủy 1 bước chốt sổ trong tháng
  const cancelMonthlyClosingStep = useCallback(
    async (stepKey, monthKey = '2026-11', reason = 'Hủy bước chốt sổ', user) => {
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền hủy bước chốt sổ!' };
      }

      const lastDay = getLastDayOfMonth(monthKey);
      if (isPeriodLocked(lastDay)) {
        return { success: false, message: `Kỳ kế toán ${monthKey} đã bị khóa sổ. Cấm hủy!` };
      }

      if (isSupabaseMode()) {
        const dbStep = findPostedClosingStepFromEntries(allJournalEntries, stepKey, monthKey);
        if (!dbStep?.voucherId) {
          return { success: false, message: 'Bước này chưa có chứng từ hợp lệ trên Sổ cái Supabase để ghi đảo!' };
        }
        const revRes = await reverseMonthlyClosingStepRemote({
          voucherId: dbStep.voucherId,
          stepKey,
          monthKey,
          reason,
          fixedAssets,
          prepaidTools,
          stations,
        });
        if (!revRes.success) {
          return { success: false, message: revRes.message || 'Lỗi ghi đảo chứng từ chốt sổ.' };
        }
        await refreshAccountingPeriod({ silent: true });
        logAuditEvent({
          action: 'CANCEL_MONTHLY_CLOSING_STEP',
          action_name: `Ghi đảo bước chốt sổ: ${stepKey}`,
          module: 'GeneralAccounting',
          user_id: user?.id || 'ACCOUNTANT',
          user_name: user?.name || 'Kế toán',
          user_role: user?.role_code || 'ACCOUNTANT',
          doc_id: revRes.reversalVoucherNo || dbStep.voucherNo,
          doc_name: `Ghi đảo bước ${stepKey} kỳ ${monthKey}: ${reason}`,
        });
        return { success: true, reversalVoucherNo: revRes.reversalVoucherNo };
      }

      const stepRecord = monthlyClosingSteps?.[monthKey]?.[stepKey];
      if (!stepRecord || !stepRecord.voucher_no) {
        return { success: false, message: 'Bước này chưa được ghi sổ!' };
      }

      const vNo = stepRecord.voucher_no;

      setManualJournalEntries((prev) =>
        (prev || []).filter((e) => e.voucher_no !== vNo)
      );

      setVoucherVault((prev) =>
        (prev || []).filter((v) => v.voucher_no !== vNo)
      );

      // Hủy đánh dấu posted_months khi rollback bước 2 hoặc bước 3 (NOTE 2)
      if (stepKey === 'STEP_2_DEPRECIATION') {
        setFixedAssets((prev) =>
          (Array.isArray(prev) ? prev : []).map((a) => ({
            ...a,
            posted_months: (Array.isArray(a.posted_months) ? a.posted_months : []).filter((m) => m !== monthKey),
          }))
        );
      } else if (stepKey === 'STEP_3_ALLOCATION') {
        setPrepaidTools((prev) =>
          (Array.isArray(prev) ? prev : []).map((c) => ({
            ...c,
            posted_months: (Array.isArray(c.posted_months) ? c.posted_months : []).filter((m) => m !== monthKey),
          }))
        );
      }

      setMonthlyClosingSteps((prev) => {
        const copy = { ...(prev || {}) };
        if (copy[monthKey]) {
          const mCopy = { ...copy[monthKey] };
          delete mCopy[stepKey];
          copy[monthKey] = mCopy;
        }
        return copy;
      });

      logAuditEvent({
        action: 'CANCEL_MONTHLY_CLOSING_STEP',
        action_name: `Hủy bước chốt sổ: ${stepKey}`,
        module: 'GeneralAccounting',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || 'Kế toán',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: vNo,
        doc_name: `Hủy bước ${stepKey} kỳ ${monthKey}: ${reason}`,
      });

      return { success: true };
    },
    [isPeriodLocked, monthlyClosingSteps, setManualJournalEntries, setVoucherVault, setMonthlyClosingSteps, setFixedAssets, setPrepaidTools, logAuditEvent, allJournalEntries, fixedAssets, prepaidTools, stations, refreshAccountingPeriod]
  );

  // Cơ chế Sửa sai Chuẩn Điều 27 Luật Kế toán 88/2015/QH13 (chặn đảo 2 lần & khóa kỳ 2 đầu)
  const adjustOrReverseJournalEntry = useCallback(
    async ({
      entryId,
      method,
      adjustmentKind = 'ACCOUNTING_ERROR',
      adjustmentDate,
      reason,
      customDebitAccount,
      customCreditAccount,
      diffAmount,
      requiresTaxAmendment: explicitTaxAmendment,
      user,
    }) => {
      const originalEntry = (allJournalEntries || []).find((e) => e.id === entryId);
      const revCheck = validateReversalOrAdjustment({
        originalEntry,
        adjustmentDate,
        lockDate: safeSystemConfig?.accountingTax?.lockDate,
        user,
      });
      if (!revCheck.success) {
        return revCheck;
      }

      const isLockedOriginal = revCheck.originalPeriodLocked;
      const isTaxDocAdjustment =
        adjustmentKind === 'TAX_INVOICE_ADJUST' ||
        adjustmentKind === 'TAX_INVOICE_REPLACE' ||
        Boolean(explicitTaxAmendment) ||
        Boolean(isLockedOriginal);

      const newVoucherNo = generateVoucherNo('NVK', adjustmentDate);
      let newDebit = originalEntry.debit_account;
      let newCredit = originalEntry.credit_account;
      let newAmount = originalEntry.amount;
      let newDesc = '';

      if (method === 'REVERSE') {
        newDebit = originalEntry.credit_account;
        newCredit = originalEntry.debit_account;
        newAmount = originalEntry.amount;
        newDesc = `${adjustmentKind === 'TAX_INVOICE_REPLACE' ? 'HĐ Thay thế / Đảo ngược' : 'Điều chỉnh đảo ngược'} cho chứng từ ${originalEntry.voucher_no || ''} ngày ${originalEntry.entry_date || ''} — Lý do: ${reason}`;
      } else {
        newDebit = customDebitAccount || originalEntry.debit_account;
        newCredit = customCreditAccount || originalEntry.credit_account;
        newAmount = Math.abs(Number(diffAmount || 0));
        newDesc = `${adjustmentKind === 'TAX_INVOICE_ADJUST' ? 'HĐ Điều chỉnh kỳ khóa sổ' : 'Điều chỉnh bổ sung'} cho chứng từ ${originalEntry.voucher_no || ''} ngày ${originalEntry.entry_date || ''} — Lý do: ${reason}`;
      }

      const newEntry = {
        id: `je-adj-${Date.now()}`,
        entry_date: adjustmentDate,
        voucher_no: newVoucherNo,
        source_module: 'REVERSAL',
        source_ref_id: entryId,
        reverses_entry_id: originalEntry.id,
        adjustedVoucherId: originalEntry.id,
        adjustedVoucherNo: originalEntry.voucher_no || '',
        adjustedOriginalDate: originalEntry.entry_date || '',
        adjustmentKind,
        requiresTaxAmendment: isTaxDocAdjustment,
        khbsStatus: isTaxDocAdjustment ? 'PENDING_KHBS' : null,
        station_code: originalEntry.station_code || 'VP',
        description: newDesc,
        debit_account: newDebit,
        credit_account: newCredit,
        amount: newAmount,
        partner_id: originalEntry.partner_id,
        partner_name: originalEntry.partner_name,
        is_auto: false,
        doc_status: 'POSTED',
        created_by: user?.name || user?.full_name || 'Kế toán',
        created_at: new Date().toISOString(),
      };

      if (isSupabaseMode()) {
        const glRes = await postPeriodOrAdjustmentVoucherRemote({
          voucherType: 'NVK',
          voucherDate: adjustmentDate,
          description: newDesc,
          stationId: originalEntry.station_id || originalEntry.station_code || null,
          partnerId: originalEntry.partner_id || null,
          partnerName: originalEntry.partner_name || '',
          isAuto: false,
          sourceModule: 'REVERSAL',
          sourceRefId: entryId,
          idempotencyKey: `adj-27:${entryId}:${newVoucherNo}`,
          stations,
          partners,
          b2bCustomers: rawCustomers,
          lines: [{
            debit_account: newDebit,
            credit_account: newCredit,
            amount: newAmount,
            description: newDesc,
            station_code: originalEntry.station_code,
            partner_name: originalEntry.partner_name,
          }],
        });
        if (glRes?.error) return { success: false, message: `Lỗi ghi sổ điều chỉnh Điều 27 lên Supabase: ${glRes.error}` };
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => {
          const prevList = Array.isArray(prev) ? prev : [];
          const updated = prevList.map((e) =>
            e.id === entryId
              ? { ...e, is_reversed: true, reversed_by: newVoucherNo, reversed_by_voucher_no: newVoucherNo }
              : e
          );
          return [newEntry, ...updated];
        });
      }

      await saveVoucherToVault({
        voucher_no: newVoucherNo,
        voucher_type: 'NVK',
        voucher_date: adjustmentDate,
        station_id: originalEntry.station_code || 'VP',
        partner_name: originalEntry.partner_name || 'Điều chỉnh sai sót kế toán (Điều 27 Luật Kế toán)',
        reason: newDesc,
        debit_account: newDebit,
        credit_account: newCredit,
        amount: newAmount,
        amount_in_words: numberToVietnameseWords(newAmount),
        adjustedVoucherId: originalEntry.id,
        requiresTaxAmendment: isTaxDocAdjustment,
        attached_docs_count: 1,
        attached_docs_note: `Chứng từ gốc số ${originalEntry.voucher_no} ngày ${originalEntry.entry_date}${isTaxDocAdjustment ? ' [Cần lập Tờ khai KHBS]' : ''}`,
        doc_status: 'POSTED',
      }, user);

      logAuditEvent({
        action: isTaxDocAdjustment ? 'ADJUST_LOCKED_TAX_INVOICE_KHBS' : 'ADJUST_JOURNAL_ENTRY_ARTICLE_27',
        action_name: isTaxDocAdjustment
          ? 'Lập bút toán điều chỉnh/thay thế kỳ khóa sổ (Cần lập KHBS)'
          : 'Điều chỉnh sai sót sổ sách chuẩn Điều 27 Luật Kế toán',
        module: 'GeneralAccounting',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || user?.full_name || 'Kế toán',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: newVoucherNo,
        doc_name: `Điều chỉnh cho ${originalEntry.voucher_no}`,
        new_values: {
          method,
          adjustmentKind,
          adjustedVoucherId: originalEntry.id,
          requiresTaxAmendment: isTaxDocAdjustment,
          newVoucherNo,
          newDebit,
          newCredit,
          newAmount,
          reason,
        },
      });

      return {
        success: true,
        voucherNo: newVoucherNo,
        entry: newEntry,
        adjustedVoucherId: originalEntry.id,
        requiresTaxAmendment: isTaxDocAdjustment,
      };
    },
    [allJournalEntries, isPeriodLocked, generateVoucherNo, saveVoucherToVault, setManualJournalEntries, logAuditEvent, numberToVietnameseWords]
  );

  // Sửa bút toán thủ công (MANUAL)
  const updateManualJournalEntry = useCallback(
    async (entryId, updatedData, reason, user) => {
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền sửa bút toán!' };
      }

      const entry = (manualJournalEntries || []).find((e) => e.id === entryId);
      if (!entry) return { success: false, message: 'Không tìm thấy bút toán!' };
      if (isPeriodLocked(entry.entry_date)) {
        return { success: false, message: `Kỳ kế toán ngày ${entry.entry_date} đã bị khóa sổ!` };
      }

      const updated = {
        ...entry,
        entry_date: updatedData.entry_date || entry.entry_date,
        debit_account: updatedData.debit_account || entry.debit_account,
        credit_account: updatedData.credit_account || entry.credit_account,
        amount: Number(updatedData.amount || entry.amount),
        description: updatedData.description || entry.description,
        tax_non_deductible: updatedData.tax_non_deductible !== undefined ? updatedData.tax_non_deductible : entry.tax_non_deductible,
        updated_at: new Date().toISOString(),
      };

      setManualJournalEntries((prev) =>
        (prev || []).map((e) => (e.id === entryId ? updated : e))
      );

      if (entry.voucher_no) {
        setVoucherVault((prev) =>
          (prev || []).map((v) =>
            v.voucher_no === entry.voucher_no
              ? {
                  ...v,
                  voucher_date: updated.entry_date,
                  debit_account: updated.debit_account,
                  credit_account: updated.credit_account,
                  amount: updated.amount,
                  amount_in_words: numberToVietnameseWords(updated.amount),
                  reason: updated.description,
                }
              : v
          )
        );
      }

      logAuditEvent({
        action: 'UPDATE_MANUAL_JOURNAL',
        action_name: 'Sửa bút toán thủ công',
        module: 'GeneralAccounting',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || 'Kế toán',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: entry.voucher_no || entry.id,
        doc_name: entry.description,
        old_values: entry,
        new_values: updated,
        note: reason,
      });

      return { success: true };
    },
    [manualJournalEntries, isPeriodLocked, setManualJournalEntries, setVoucherVault, logAuditEvent, numberToVietnameseWords]
  );

  // Xóa bút toán nháp (DRAFT): CẤM xóa cứng bút toán đã POSTED hoặc bút toán is_auto === true (append-only)
  const deleteManualJournalEntry = useCallback(
    async (entryId, reason, user) => {
      const entry = (manualJournalEntries || []).find((e) => e.id === entryId);
      const delCheck = validateDeleteManualJournal({
        entry,
        lockDate: safeSystemConfig?.accountingTax?.lockDate,
        user,
      });
      if (!delCheck.success) {
        return delCheck;
      }

      setManualJournalEntries((prev) => (prev || []).filter((e) => e.id !== entryId));

      logAuditEvent({
        action: 'DELETE_DRAFT_JOURNAL',
        action_name: 'Xóa bút toán nháp (DRAFT)',
        module: 'GeneralAccounting',
        user_id: user?.id || 'ACCOUNTANT',
        user_name: user?.name || 'Kế toán',
        user_role: user?.role_code || 'ACCOUNTANT',
        doc_id: entry.voucher_no || entry.id,
        doc_name: entry.description,
        old_values: entry,
        note: reason,
      });

      return { success: true };
    },
    [manualJournalEntries, safeSystemConfig, setManualJournalEntries, logAuditEvent]
  );

  // addPurchaseInvoice, updatePurchaseInvoice, deletePurchaseInvoice, postPurchaseInvoiceToLedger, unlockPurchaseInvoice được ủy quyền qua createAccountingBccActions (bccSettlementService.js)

  // Lấy tồn tiền mặt két sắt tại trạm (Supabase: get_station_safe_cash_summary_rpc; Local: tính từ sổ cục bộ)
  const getStationSafeCash = useCallback(
    (stationCodeOrId) =>
      computeStationSafeCashBalance({
        stationCodeOrId,
        stations,
        initialStations: INITIAL_STATIONS,
        stationSafeCashSummary,
        openingBalances,
        shiftLogs,
        manualJournalEntries,
      }),
    [stations, stationSafeCashSummary, openingBalances, shiftLogs, manualJournalEntries]
  );

  // Duy nhất 1 nguồn chân lý: Import Hóa đơn Nhập Xăng Dầu XML & Đồng bộ nguyên tử 4 phân hệ
  const importFuelPurchaseXml = useCallback(
    async ({ invoice, stationId, tankId, paymentMethod = '331' }, currentUser) => {
      if (!invoice) return { success: false, message: 'Dữ liệu hóa đơn không hợp lệ!' };

      const sellerTaxCode = String(invoice.seller_tax_code || invoice.sellerTaxCode || '').trim();
      const serial = String(invoice.serial || invoice.invoice_serial || '').trim();
      const invoiceNo = String(invoice.invoice_no || invoice.invoiceNo || '').trim();
      const uniqueKey = `${sellerTaxCode}_${serial}_${invoiceNo}`.trim();

      if (!uniqueKey || uniqueKey === '__') {
        return { success: false, message: 'Thiếu thông tin nhận dạng hóa đơn (MST, Ký hiệu, Số HĐ)!' };
      }

      // 1. Chống trùng lặp
      const existingInPurchase = (purchaseInvoices || []).find((p) => p.unique_key === uniqueKey);
      if (existingInPurchase) {
        return {
          success: false,
          message: `Hóa đơn này đã tồn tại trong hệ thống (MST: ${sellerTaxCode}, Ký hiệu: ${serial}, Số: ${invoiceNo})!`,
        };
      }

      const invDate = invoice.invoice_date || invoice.invoiceDate || getTodayVN();
      if (isPeriodLocked(invDate)) {
        return {
          success: false,
          message: `Kỳ kế toán ngày ${invDate} đã bị khóa sổ. Không thể nhập hóa đơn!`,
        };
      }

      // Tự động cập nhật / upsert Nhà cung cấp vào Danh bạ Đối tác theo MST (NOTE 1)
      const sellerName = invoice.seller_name || invoice.sellerName || 'Nhà cung cấp Xăng dầu';
      upsertPartnerByTaxCode({
        tax_code: sellerTaxCode,
        name: sellerName,
        address: invoice.seller_address || invoice.sellerAddress || '',
        phone_number: invoice.seller_phone || '',
        is_supplier: true,
      }, 'SUPPLIER');

      // 2. Nhận diện mặt hàng chính xác bằng matchFuelItem
      const rawItemName = invoice.item_name || invoice.goods_name || invoice.fuel_name || invoice.item_code || '';
      const matched = matchFuelItem(rawItemName, itemsCatalog);
      const fuelItemCode = matched?.item_code || 'RON95_III';
      const fuelItemName = matched?.fuel_name || 'Xăng RON 95-III';

      const liters = Number(invoice.liters || invoice.quantity || 0);
      const unitPrice = Number(invoice.unit_price || invoice.unitPrice || 0);
      const preTaxAmount = Number(
        invoice.pre_tax_amount || invoice.preTaxAmount || Math.round(liters * unitPrice) || 0
      );
      const vatRate = Number(invoice.vat_rate ?? invoice.vatRate ?? 10);
      const vatAmount = Number(
        invoice.vat_amount || invoice.vatAmount || Math.round(preTaxAmount * (vatRate / 100))
      );
      const totalAmount = Number(invoice.total_amount || invoice.totalAmount || (preTaxAmount + vatAmount));

      const now = new Date();
      const voucherNo = generateVoucherNo('NK', invDate);
      const entryId = Date.now() + Math.floor(Math.random() * 1000);

      const rawStationHint = String(stationId || invoice.station_code || invoice.station_id || currentUser?.station_id || '').toUpperCase();
      const stList = (Array.isArray(stations) && stations.length > 0) ? stations : (!isSupabaseMode() ? INITIAL_STATIONS : []);
      const stObj =
        stList.find(
          (s) =>
            (rawStationHint && (sameStationId(s.id, rawStationHint) || String(s.code || '').toUpperCase() === rawStationHint || String(s.station_code || '').toUpperCase() === rawStationHint))
        ) || stList[0] || { id: stationId || '', station_code: '', code: '' };

      const matchingTank = (Array.isArray(tankBaremTables) ? tankBaremTables : []).find(
        (tb) =>
          (tb.station_code === (stObj.station_code || stObj.code) || sameStationId(tb.station_id, stObj.id)) &&
          String(tb.fuel_type || tb.item_code || '').toUpperCase().replace(/-/g, '_') === String(fuelItemCode || '').toUpperCase().replace(/-/g, '_')
      );
      const resolvedTankId = tankId || matchingTank?.id || '';

      // Target 1: purchaseInvoices
      const newPurchaseInvoice = {
        id: `pinv-${Date.now()}`,
        unique_key: uniqueKey,
        seller_name: invoice.seller_name || invoice.supplier_name || 'Nhà cung cấp Xăng dầu',
        seller_tax_code: sellerTaxCode,
        serial: serial,
        invoice_no: invoiceNo,
        invoice_date: invDate,
        expense_type: 'FUEL_INVENTORY',
        item_code: fuelItemCode,
        fuel_name: fuelItemName,
        liters: liters,
        unit_price: unitPrice,
        pre_tax_amount: preTaxAmount,
        vat_rate: vatRate,
        vat_amount: vatAmount,
        total_amount: totalAmount,
        vat_deductible: true,
        debit_account: '1561',
        credit_account: paymentMethod === '1121' ? '1121' : '331',
        description: `Nhập ${fuelItemName} theo HĐ ${serial}-${invoiceNo} cho ${stObj.station_name || stObj.name}`,
        station_id: stObj.id,
        station_code: stObj.station_code || stObj.code,
        tank_id: resolvedTankId,
        doc_status: 'POSTED',
        voucher_no: voucherNo,
        journal_entry_id: entryId,
        created_at: now.toISOString(),
        created_by_name: currentUser?.full_name || 'Hệ thống',
        source_module: 'PURCHASE_INVOICE_XML',
        synced_with_tank: true,
      };

      // Target 2: tankDeliveries
      const newTankDelivery = {
        id: Date.now() + 1,
        unique_key: uniqueKey,
        invoice_no: `${serial}-${invoiceNo}`,
        invoice_date: invDate,
        supplier_name: newPurchaseInvoice.seller_name,
        item_code: fuelItemCode,
        fuel_name: fuelItemName,
        station_id: stObj.id,
        station_code: stObj.station_code || stObj.code,
        tank_id: resolvedTankId,
        liters: liters,
        unit_price: unitPrice,
        amount: preTaxAmount,
        voucher_no: voucherNo,
        synced_source: 'XML_INVOICE',
        created_at: now.toISOString(),
      };

      // Target 3: manualJournalEntries
      const creditAcc = paymentMethod === '1121' ? '1121' : '331';
      const newJournalEntries = [
        {
          id: entryId,
          voucher_no: voucherNo,
          entry_date: invDate,
          debit_account: '1561',
          credit_account: creditAcc,
          amount: preTaxAmount,
          description: `Nhập kho ${fuelItemName} HĐ ${serial}-${invoiceNo} - ${stObj.station_name || stObj.name}`,
          partner_name: newPurchaseInvoice.seller_name,
          partner_tax_code: sellerTaxCode,
          station_code: stObj.station_code || stObj.code,
          station_id: stObj.id,
          source_module: 'PURCHASE_INVOICE',
          unique_key: uniqueKey,
          doc_status: 'POSTED',
          created_at: now.toISOString(),
        },
      ];
      if (vatAmount > 0) {
        newJournalEntries.push({
          id: entryId + 1,
          voucher_no: voucherNo,
          entry_date: invDate,
          debit_account: '1331',
          credit_account: creditAcc,
          amount: vatAmount,
          description: `Thuế GTGT đầu vào được khấu trừ HĐ ${serial}-${invoiceNo}`,
          partner_name: newPurchaseInvoice.seller_name,
          partner_tax_code: sellerTaxCode,
          station_code: stObj.station_code || stObj.code,
          station_id: stObj.id,
          source_module: 'PURCHASE_INVOICE',
          unique_key: uniqueKey,
          doc_status: 'POSTED',
          created_at: now.toISOString(),
        });
      }

      // Target 4: voucherVault
      const vaultEntry = {
        id: `vault-nk-${Date.now()}`,
        voucher_no: voucherNo,
        voucher_type: 'NK',
        voucher_name: 'Phiếu Nhập Kho Xăng Dầu',
        issue_date: invDate,
        amount: totalAmount,
        pre_tax_amount: preTaxAmount,
        vat_amount: vatAmount,
        amount_words: numberToVietnameseWords
          ? numberToVietnameseWords(totalAmount)
          : `${totalAmount.toLocaleString('vi-VN')} đồng`,
        person_name: newPurchaseInvoice.seller_name,
        station_id: stObj.id,
        station_code: stObj.station_code || stObj.code,
        unique_key: uniqueKey,
        lines: [
          {
            item_name: fuelItemName,
            item_code: fuelItemCode,
            unit: 'Lít',
            quantity: liters,
            unit_price: unitPrice,
            amount: preTaxAmount,
            debit_account: '1561',
            credit_account: creditAcc,
          },
        ],
        created_at: now.toISOString(),
      };

      // Atomic commit (Supabase Single Source of Truth + Local fallback)
      if (isSupabaseMode() && userProfile?.company_id) {
        if (typeof addPurchaseInvoice === 'function') {
          const piRes = await addPurchaseInvoice(newPurchaseInvoice);
          if (piRes?.error) {
            return { success: false, message: `Lỗi lưu hóa đơn nhập xăng dầu: ${piRes.error}` };
          }
        }
        if (typeof addTankDeliveryRef.current === 'function') {
          await addTankDeliveryRef.current([newTankDelivery]);
        }
        const glRes = await postManualVoucherBundleRemote({
          voucherType: 'NK',
          voucherDate: invDate,
          description: newPurchaseInvoice.description,
          stationId: stObj.id || null,
          partnerName: newPurchaseInvoice.seller_name,
          isAuto: true,
          sourceModule: 'PURCHASE_INVOICE_XML',
          idempotencyKey: `xml-fuel:${uniqueKey}`,
          stations,
          partners,
          lines: newJournalEntries.map((e) => ({
            debit_account: e.debit_account,
            credit_account: e.credit_account,
            amount: e.amount,
            description: e.description,
            station_id: stObj.id || null,
            partner_name: e.partner_name,
          })),
        });
        if (glRes?.error) {
          return { success: false, message: `Lỗi ghi sổ cái nhập xăng dầu: ${glRes.error}` };
        }
        await refreshAccountingPeriod({ silent: true });
      } else {
        setPurchaseInvoices((prev) => [newPurchaseInvoice, ...(Array.isArray(prev) ? prev : [])]);
        setTankDeliveries((prev) => [newTankDelivery, ...(Array.isArray(prev) ? prev : [])]);
        setManualJournalEntries((prev) => [...(Array.isArray(prev) ? prev : []), ...newJournalEntries]);
        setVoucherVault((prev) => [vaultEntry, ...(Array.isArray(prev) ? prev : [])]);
      }

      logAuditEvent({
        action: 'IMPORT_FUEL_PURCHASE_XML',
        action_name: 'Import Hóa đơn Nhập Xăng dầu XML & Đồng bộ 4 phân hệ',
        module: 'DataContext',
        actor: currentUser?.full_name || 'Kế toán',
        details: `Nhập ${liters.toLocaleString('vi-VN')}L ${fuelItemName} theo HĐ ${serial}-${invoiceNo} cho ${stObj.station_code || stObj.code}. Sinh phiếu ${voucherNo}.`,
      });

      return {
        success: true,
        voucher_no: voucherNo,
        message: `Đã đồng bộ thành công HĐ ${invoiceNo} (${liters.toLocaleString('vi-VN')}L ${fuelItemName}) vào Kho & Sổ 1561!`,
      };
    },
    [purchaseInvoices, isPeriodLocked, itemsCatalog, voucherVault, stations, userProfile?.company_id, addPurchaseInvoice, refreshAccountingPeriod, numberToVietnameseWords, setPurchaseInvoices, setTankDeliveries, setManualJournalEntries, setVoucherVault, logAuditEvent]
  );

  // Mở khóa hoặc xóa Hóa đơn Nhập Xăng Dầu XML đồng bộ
  const deleteOrUnlockFuelPurchaseXml = useCallback(
    async (uniqueKeyOrId, currentUser, isDelete = false) => {
      const inv = (purchaseInvoices || []).find((p) => p.unique_key === uniqueKeyOrId || p.id === uniqueKeyOrId);
      if (!inv) return { success: false, message: 'Không tìm thấy hóa đơn cần thao tác!' };

      if (isPeriodLocked(inv.invoice_date)) {
        return { success: false, message: `Kỳ kế toán ngày ${inv.invoice_date} đã khóa sổ!` };
      }

      const key = inv.unique_key;
      const vNo = inv.voucher_no;

      if (isDelete) {
        setPurchaseInvoices((prev) => (prev || []).filter((p) => p.unique_key !== key && p.id !== inv.id));
        setTankDeliveries((prev) => (prev || []).filter((d) => d.unique_key !== key && d.voucher_no !== vNo));
        setManualJournalEntries((prev) => (prev || []).filter((e) => e.unique_key !== key && e.voucher_no !== vNo));
        setVoucherVault((prev) => (prev || []).filter((v) => v.unique_key !== key && v.voucher_no !== vNo));
      } else {
        setPurchaseInvoices((prev) =>
          (prev || []).map((p) =>
            p.unique_key === key || p.id === inv.id
              ? { ...p, doc_status: 'DRAFT', voucher_no: null, journal_entry_id: null }
              : p
          )
        );
        setTankDeliveries((prev) => (prev || []).filter((d) => d.unique_key !== key && d.voucher_no !== vNo));
        setManualJournalEntries((prev) => (prev || []).filter((e) => e.unique_key !== key && e.voucher_no !== vNo));
        setVoucherVault((prev) => (prev || []).filter((v) => v.unique_key !== key && v.voucher_no !== vNo));
      }

      logAuditEvent({
        action: isDelete ? 'DELETE_FUEL_PURCHASE_XML' : 'UNLOCK_FUEL_PURCHASE_XML',
        action_name: isDelete ? 'Xóa Hóa đơn Nhập Xăng Dầu XML' : 'Mở khóa Hóa đơn Nhập Xăng Dầu XML',
        module: 'DataContext',
        actor: currentUser?.full_name || 'Kế toán',
        details: `${isDelete ? 'Xóa' : 'Mở khóa'} HĐ ${inv.invoice_no} (${key}), đồng bộ xóa chứng từ ${vNo} trên 4 phân hệ`,
      });

      return { success: true, message: `Đã ${isDelete ? 'xóa' : 'mở khóa'} thành công hóa đơn và đồng bộ kho!` };
    },
    [purchaseInvoices, isPeriodLocked, setPurchaseInvoices, setTankDeliveries, setManualJournalEntries, setVoucherVault, logAuditEvent]
  );

  // Hoàn ứng Tạm ứng theo Thông tư 99 / Mẫu 04-TT
  const settleAdvanceRequest = useCallback(
    async ({ requestId, spentItems = [], refundDestination = '1111-VP', excessPaySource = '1111-VP', notes = '' }, currentUser) => {
      const req = (requests || []).find((r) => r.id === requestId || r.request_code === requestId);
      if (!req) return { success: false, message: 'Không tìm thấy đề nghị tạm ứng!' };

      const advanceAmount = Number(req.amount || 0);
      const totalSpent = spentItems.reduce((s, it) => s + Number(it.amount || 0), 0);
      const diff = advanceAmount - totalSpent; // > 0: thừa hoàn trả quỹ; < 0: thiếu chi bù; = 0: vừa đủ

      const now = new Date();
      const yy = String(now.getFullYear()).slice(-2);
      const mm = String(now.getMonth() + 1).padStart(2, '0');
      const seq = (voucherVault?.length || 0) + 1;
      const settlementNo = `QTTU-${yy}${mm}-${String(seq).padStart(4, '0')}`;
      const entryDate = getTodayVN();

      const createdEntries = [];
      const entryId = Date.now();

      // 1. Hạch toán các khoản thực chi: Nợ 641/642/1331 / Có 141
      spentItems.forEach((it, idx) => {
        const itemAmt = Number(it.amount || 0);
        if (itemAmt > 0) {
          createdEntries.push({
            id: entryId + idx,
            voucher_no: settlementNo,
            entry_date: entryDate,
            debit_account: it.expense_account || '641',
            credit_account: '141',
            amount: itemAmt,
            description: `Thực chi hoàn ứng #${req.request_code}: ${it.description || 'Chi phí bảo dưỡng/vận hành'}`,
            partner_name: req.requester_name,
            station_code: req.station_name || 'VP',
            source_module: 'ADVANCE_SETTLEMENT',
            source_ref_id: req.id,
            doc_status: 'POSTED',
            created_at: now.toISOString(),
          });
        }
      });

      let refundVoucherNo = null;
      // 2. Chênh lệch
      if (diff > 0) {
        // Nhân viên hoàn trả tiền thừa: Nợ 1111-VP hoặc 1121 / Có 141
        const vType = String(refundDestination).includes('112') ? 'BC' : 'PT';
        refundVoucherNo = `${vType}-${yy}${mm}-${String(seq + 1).padStart(4, '0')}`;
        createdEntries.push({
          id: entryId + 100,
          voucher_no: refundVoucherNo,
          entry_date: entryDate,
          debit_account: refundDestination,
          credit_account: '141',
          amount: diff,
          description: `Thu hoàn trả tiền tạm ứng thừa #${req.request_code} (${req.requester_name})`,
          partner_name: req.requester_name,
          station_code: req.station_name || 'VP',
          source_module: 'ADVANCE_SETTLEMENT',
          source_ref_id: req.id,
          doc_status: 'POSTED',
          created_at: now.toISOString(),
        });
      } else if (diff < 0) {
        // Công ty thanh toán thêm cho nhân viên: Nợ 141 / Có 1111-VP hoặc 1121
        const absDiff = Math.abs(diff);
        const vType = String(excessPaySource).includes('112') ? 'BN' : 'PC';
        refundVoucherNo = `${vType}-${yy}${mm}-${String(seq + 1).padStart(4, '0')}`;
        createdEntries.push({
          id: entryId + 100,
          voucher_no: refundVoucherNo,
          entry_date: entryDate,
          debit_account: '141',
          credit_account: excessPaySource,
          amount: absDiff,
          description: `Chi trả thêm tiền tạm ứng thiếu #${req.request_code} (${req.requester_name})`,
          partner_name: req.requester_name,
          station_code: req.station_name || 'VP',
          source_module: 'ADVANCE_SETTLEMENT',
          source_ref_id: req.id,
          doc_status: 'POSTED',
          created_at: now.toISOString(),
        });
      }

      // Lưu Giấy thanh toán tạm ứng vào voucherVault
      const vaultDoc = {
        id: `vault-qttu-${Date.now()}`,
        voucher_no: settlementNo,
        voucher_type: 'QTTU',
        voucher_name: 'Giấy Thanh Toán Tiền Tạm Ứng (Mẫu 04-TT)',
        issue_date: entryDate,
        amount: totalSpent,
        advance_amount: advanceAmount,
        diff_amount: diff,
        amount_words: numberToVietnameseWords
          ? numberToVietnameseWords(totalSpent)
          : `${totalSpent.toLocaleString('vi-VN')} đồng`,
        person_name: req.requester_name,
        reason: req.title || req.reason || 'Quyết toán hoàn ứng kinh phí hoạt động',
        items: spentItems.map((it) => ({
          item_name: it.description || 'Chi phí',
          invoice_ref: it.invoice_ref || '',
          amount: Number(it.amount || 0),
          debit_account: it.expense_account || '641',
        })),
        doc_status: 'POSTED',
        created_at: now.toISOString(),
      };

      if (isSupabaseMode()) {
        if (createdEntries.length > 0) {
          const glRes = await postPeriodOrAdjustmentVoucherRemote({
            voucherType: 'NVK',
            voucherDate: entryDate,
            description: `Hoàn ứng tạm ứng #${req.request_code} (${req.requester_name})`,
            stationId: req.station_id || null,
            partnerName: req.requester_name,
            isAuto: true,
            sourceModule: 'ADVANCE_SETTLEMENT',
            sourceRefId: req.id,
            idempotencyKey: `adv-settle:${req.id}:${settlementNo}`,
            stations,
            partners,
            lines: createdEntries.map((ce) => ({
              debit_account: ce.debit_account,
              credit_account: ce.credit_account,
              amount: ce.amount,
              description: ce.description,
              partner_name: ce.partner_name,
            })),
          });
          if (glRes?.error) return { success: false, message: `Lỗi ghi sổ hoàn ứng tạm ứng lên Supabase: ${glRes.error}` };
        }
        await saveVoucherToVault(
          {
            voucher_no: settlementNo,
            voucher_type: 'QTTU',
            voucher_date: entryDate,
            station_id: req.station_id || 'ALL',
            partner_name: req.requester_name,
            reason: vaultDoc.reason,
            debit_account: createdEntries[0]?.debit_account || '641',
            credit_account: '141',
            amount: totalSpent,
            doc_status: 'POSTED',
            source_ref_id: req.id,
          },
          currentUser || userProfile
        );
        markRequestDisbursed(req.id, settlementNo, '141');
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [...(Array.isArray(prev) ? prev : []), ...createdEntries]);
        setVoucherVault((prev) => [vaultDoc, ...(Array.isArray(prev) ? prev : [])]);
      }

      // Cập nhật trạng thái đề nghị
      setRequests((prev) =>
        (prev || []).map((r) =>
          r.id === req.id
            ? {
                ...r,
                status: 'PAID',
                settlement_status: 'SETTLED',
                is_settled: true,
                settlement_no: settlementNo,
                settlement_diff: diff,
                settlement_refund_voucher: refundVoucherNo,
                settlement_items: spentItems,
                settled_at: now.toISOString(),
                settled_by: currentUser?.full_name || 'Kế toán',
              }
            : r
        )
      );

      // Thêm vào advanceSettlements
      const newAdvSettlement = {
        id: Date.now(),
        settlement_code: settlementNo,
        request_code: req.request_code,
        employee_name: req.requester_name,
        station_code: req.station_code || 'HSP-CH01',
        station_name: req.station_name || 'Trạm Xăng Dầu Hà Sơn 01',
        settlement_date: entryDate,
        advance_amount: advanceAmount,
        actual_spent_amount: totalSpent,
        diff_amount: diff,
        note: notes || `Hoàn ứng tạm ứng ${req.request_code}`,
      };
      setAdvanceSettlements((prev) => [newAdvSettlement, ...(Array.isArray(prev) ? prev : [])]);

      logAuditEvent({
        action: 'SETTLE_ADVANCE_REQUEST',
        action_name: 'Hoàn ứng tạm ứng TT141',
        module: 'Requests',
        actor: currentUser?.full_name || 'Kế toán',
        details: `Hoàn ứng cho đề nghị ${req.request_code} (Đã ứng: ${advanceAmount.toLocaleString('vi-VN')} đ, Thực chi: ${totalSpent.toLocaleString('vi-VN')} đ, Chênh lệch: ${diff.toLocaleString('vi-VN')} đ). Sinh chứng từ ${settlementNo}.`,
      });

      return {
        success: true,
        settlementNo,
        diff,
        message: `Đã hoàn ứng thành công ${req.request_code}! (Tồn tạm ứng 141 = 0)`,
      };
    },
    [requests, voucherVault, numberToVietnameseWords, setManualJournalEntries, setVoucherVault, setRequests, setAdvanceSettlements, logAuditEvent]
  );

  // Đối soát & Ghi sổ hàng loạt sao kê ngân hàng
  const reconcileBankBatch = useCallback(
    async ({ matchedPairs = [], bankAccount = '1121.VCB' }, currentUser) => {
      if (!Array.isArray(matchedPairs) || matchedPairs.length === 0) {
        return { success: false, message: 'Chưa có dòng sao kê nào được chọn để đối khớp!' };
      }

      const now = new Date();
      const yy = String(now.getFullYear()).slice(-2);
      const mm = String(now.getMonth() + 1).padStart(2, '0');
      const newEntries = [];
      const newVouchers = [];
      const newReconciledIds = [];
      let seq = voucherVault?.length || 0;

      for (const pair of matchedPairs) {
        seq += 1;
        const bankRow = pair.bankRow;
        const erpRecord = pair.erpRecord;
        const matchType = pair.matchType || 'OTHER';
        const isCredit = Number(bankRow.creditAmount || bankRow.inflow || 0) > 0;
        const amount = isCredit
          ? Number(bankRow.creditAmount || bankRow.inflow || 0)
          : Number(bankRow.debitAmount || bankRow.outflow || 0);

        const vType = isCredit ? 'BC' : 'BN';
        const vNo = `${vType}-${yy}${mm}-${String(seq).padStart(4, '0')}`;
        const entryDate = bankRow.date || getTodayVN();
        const jeId = Date.now() + seq;

        let debitAcc = isCredit ? bankAccount : '331';
        let creditAcc = isCredit ? '1111-CH01' : bankAccount;

        let skipJournalEntry = false;

        if (matchType === 'SHIFT_DEPOSIT' || matchType === 'SHIFT_113') {
          debitAcc = bankAccount;
          const stCode = erpRecord?.station_code || erpRecord?.code || 'HSP-CH01';
          const stationCreditAccount = stCode.startsWith('1111')
            ? stCode
            : (stCode.startsWith('HSP-') ? `1111-${stCode.replace('HSP-', '')}` : `1111.${stCode}`);
          creditAcc = stationCreditAccount;
          const targetShiftId = erpRecord?.shift_id || erpRecord?.id;
          const matchedShift = (Array.isArray(shiftLogs) ? shiftLogs : []).find(
            (s) =>
              (targetShiftId && (s.id === targetShiftId || String(s.id) === String(targetShiftId))) ||
              (s.bank_deposit_status === 'PENDING_CONFIRM' &&
                (s.station_code === stCode || stCode.includes(`CH0${s.station_id}`)) &&
                Math.abs(Number(s.bank_deposited || 0) - amount) <= 1000)
          );
          if (matchedShift) {
            if (isSupabaseMode()) {
              markShiftBankDepositedRemote({
                shiftId: matchedShift.id,
                bankAccount,
                confirmedBy: userProfile?.id || null,
              }).catch(() => {});
            }
            setShiftLogs((prev) =>
              (Array.isArray(prev) ? prev : []).map((s) =>
                s.id === matchedShift.id
                  ? { ...s, bank_deposit_status: 'CONFIRMED', target_bank_account: bankAccount }
                  : s
              )
            );
          }
        } else if (matchType === 'POS_131' || matchType === 'POS_113' || matchType === 'RETAIL_131') {
          debitAcc = bankAccount;
          creditAcc = '131';
        } else if (matchType === 'B2B_131') {
          debitAcc = bankAccount;
          creditAcc = '131';
        } else if (matchType === 'PAYROLL_334') {
          debitAcc = '334';
          creditAcc = bankAccount;
        } else if (matchType === 'SUPPLIER_331') {
          debitAcc = '331';
          creditAcc = bankAccount;
        } else if (matchType === 'LOAN_PRINCIPAL_341') {
          debitAcc = '341';
          creditAcc = bankAccount;
        } else if (matchType === 'LOAN_INTEREST_635') {
          debitAcc = '635';
          creditAcc = bankAccount;
        } else if (matchType === 'TAX_INSURANCE_338' || matchType === 'INSURANCE_3383') {
          debitAcc = '3383';
          creditAcc = bankAccount;
        } else if (matchType === 'REQUEST_PAYMENT' || matchType === 'BANK_FEE_6427') {
          debitAcc = erpRecord?.expense_account || '6427';
          creditAcc = bankAccount;
        } else if (matchType === 'QR_M16_MATCH') {
          const hasExistingShiftQr = (Array.isArray(shiftLogs) ? shiftLogs : []).some((sh) => {
            const shQr = Number(sh.qr_transfer_collected ?? sh.customer_bank_transfer ?? 0);
            return shQr > 0 && Math.abs(shQr - amount) <= 1000 && (!sh.shift_date || !entryDate || sh.shift_date === entryDate);
          });
          if (hasExistingShiftQr) {
            skipJournalEntry = true;
          } else {
            debitAcc = bankAccount;
            creditAcc = '131';
          }
        }

        // Ưu tiên tài khoản đối ứng do người dùng chỉnh sửa hoặc engine gợi ý
        if (!skipJournalEntry) {
          if (pair.suggestedDebit || bankRow.suggestedDebit) {
            debitAcc = String(pair.suggestedDebit || bankRow.suggestedDebit).trim();
          }
          const customCredit = pair.suggestedCredit || bankRow.suggestedCredit;
          if (customCredit && !(matchType === 'QR_M16_MATCH' && String(customCredit).startsWith('1121'))) {
            creditAcc = String(customCredit).trim();
          }

          const resolvedPartnerId = pair.partnerId || bankRow.partnerId || null;
          const resolvedPartnerName = pair.partnerName || bankRow.partnerName || bankRow.counterparty || erpRecord?.name || '';

          newEntries.push({
            id: jeId,
            row_id: bankRow.id || null,
            voucher_no: vNo,
            entry_date: entryDate,
            debit_account: debitAcc,
            credit_account: creditAcc,
            amount: amount,
            description: bankRow.description || `Đối khớp sao kê ${bankAccount} - ${vNo}`,
            partner_id: resolvedPartnerId,
            partner_name: resolvedPartnerName,
            is_internal_transfer: Boolean(pair.isInternalTransfer || bankRow.isInternalTransfer),
            source_module: 'BANK_RECONCILE',
            source_ref_id: bankRow.refNo || bankRow.id,
            reconciled: true,
            reconciled_at: now.toISOString(),
            doc_status: 'POSTED',
            created_at: now.toISOString(),
          });
        }

        newVouchers.push({
          id: `vault-${vNo}`,
          voucher_no: vNo,
          voucher_type: vType,
          voucher_name: isCredit ? 'Giấy Báo Có Ngân Hàng' : 'Giấy Báo Nợ / Ủy Nhiệm Chi',
          issue_date: entryDate,
          amount: amount,
          amount_words: numberToVietnameseWords
            ? numberToVietnameseWords(amount)
            : `${amount.toLocaleString('vi-VN')} đồng`,
          bank_account: bankAccount,
          reason: bankRow.description || 'Đối soát sao kê tài khoản ngân hàng',
          doc_status: 'POSTED',
          created_at: now.toISOString(),
        });

        if (bankRow.id) newReconciledIds.push(bankRow.id);
        if (erpRecord?.id) newReconciledIds.push(erpRecord.id);
      }

      const nextReconciledIds = [...new Set([...(Array.isArray(bankReconciledIds) ? bankReconciledIds : []), ...newReconciledIds])];

      if (isSupabaseMode() && userProfile?.company_id) {
        const postRes = await postBankStatementEntriesRemote({
          entries: newEntries,
          bankAccount,
          sourceModule: 'BANK_RECONCILE',
          stations,
          partners,
          b2bCustomers: rawCustomers,
        });

        if (postRes.postedEntries.length === 0 && newEntries.length > 0) {
          const firstErr = postRes.errors[0]?.error || 'Không thể ghi sổ các dòng sao kê vào Supabase.';
          return {
            success: false,
            count: 0,
            createdCount: 0,
            errors: postRes.errors,
            message: `Ghi sổ thất bại (${postRes.errors.length}/${newEntries.length} dòng lỗi): ${firstErr}`,
          };
        }

        const postedRowIds = postRes.postedEntries.map((e) => e.row_id).filter(Boolean);
        const failedIds = postRes.errors.map((e) => {
          const src = newEntries.find((it) => it.id === e.id);
          return src?.row_id || e.id;
        });

        setBankReconciledIds(nextReconciledIds);
        await patchSystemConfigExtraRemote({
          companyId: userProfile.company_id,
          patch: { bank_reconciled_ids: nextReconciledIds },
          userId: userProfile?.id || null,
        });
        await refreshAccountingPeriod({ silent: true });

        logAuditEvent({
          action: 'RECONCILE_BANK_BATCH',
          action_name: 'Duyệt Đối khớp & Ghi sổ Hàng loạt Sao kê Ngân hàng',
          module: 'TreasuryAndLoans',
          actor: currentUser?.full_name || 'Kế toán',
          details: `Ghi sổ thành công ${postRes.postedEntries.length}/${newEntries.length} giao dịch sao kê TK ${bankAccount} (${postRes.postedVoucherNos.join(', ')}).`,
        });

        const errNote =
          postRes.errors.length > 0
            ? ` (${postRes.errors.length} dòng lỗi giữ lại để kiểm tra: ${postRes.errors[0].error})`
            : '';

        return {
          success: true,
          count: postRes.postedEntries.length,
          createdCount: postRes.postedEntries.length,
          postedRowIds,
          failedIds,
          errors: postRes.errors,
          vouchers: postRes.postedVoucherNos,
          message: `Đã ghi sổ ${postRes.postedEntries.length}/${newEntries.length} chứng từ sao kê vào ${bankAccount}.${errNote}`,
        };
      }

      setManualJournalEntries((prev) => [...(Array.isArray(prev) ? prev : []), ...newEntries]);
      setVoucherVault((prev) => [...newVouchers, ...(Array.isArray(prev) ? prev : [])]);
      setBankReconciledIds(nextReconciledIds);

      logAuditEvent({
        action: 'RECONCILE_BANK_BATCH',
        action_name: 'Duyệt Đối khớp & Ghi sổ Hàng loạt Sao kê Ngân hàng',
        module: 'TreasuryAndLoans',
        actor: currentUser?.full_name || 'Kế toán',
        details: `Đối khớp thành công ${matchedPairs.length} giao dịch cho TK ${bankAccount}, tự động sinh ${newVouchers.length} chứng từ BC/BN.`,
      });

      return {
        success: true,
        count: matchedPairs.length,
        createdCount: newEntries.length,
        postedRowIds: matchedPairs.map((p) => p.bankRow?.id).filter(Boolean),
        failedIds: [],
        vouchers: newVouchers.map((v) => v.voucher_no),
        message: `Đã đối khớp & ghi sổ thành công ${matchedPairs.length} giao dịch sao kê vào ${bankAccount}.`,
      };
    },
    [voucherVault, shiftLogs, bankReconciledIds, userProfile, stations, partners, rawCustomers, numberToVietnameseWords, setShiftLogs, setManualJournalEntries, setVoucherVault, setBankReconciledIds, refreshAccountingPeriod, logAuditEvent]
  );

  // Alias tương thích ngược cho runPeriodEndClosing
  const runPeriodEndClosing = useCallback(
    async (periodMonth = '2026-11') => {
      const res = await runPeriodClosing(periodMonth, Number(safeSystemConfig?.accountingTax?.citRate ?? 20));
      return res?.summary || { totalRev: 0, totalExpense: 0, netProfit: 0 };
    },
    [runPeriodClosing, safeSystemConfig]
  );

  const clearAllDemoData = () => {
    if (import.meta.env.PROD || isSupabaseMode()) return;
    setRequests([]);
    setShiftLogs([]);
    setCreditTransactions([]);
    setTankLogs([]);
    setTankerReceipts([]);
    setInternalSupplyLogs([]);
    setInventoryBatches([]);
    setTasks([]);
    setManualJournalEntries([]);
    setAdvanceSettlements([]);
    setSupplierPayments([]);
    setXmlInputInvoices([]);
    setOutputInvoices([]);
    setIssuedVouchers([]);
    setVoucherVault([]);
    setCashCountLogs([]);
    batchVoucherSeqRef.current = {};
    setMatchedDebtVouchers([]);
    setBankReconciledIds([]);
    setShareholderEquityLogs([]);
    setComplianceDocs([]);
    setMaintenanceLogs([]);
    setBankLoans([]);
    setAuditLogs([]);
    setAttendanceMatrices({});
    setMonthlyClosingSteps({});
    setPurchaseInvoices([]);
    setTankDeliveries([]);
    setDailyReconciliations([]);
    setCashDeposits([]);
    setSalesInvoices([]);
    setOfficeCostAllocationConfig({ method: 'LITERS', periodMonth: '2026-11', lastRun: null, allocations: [] });
    setRawCustomers((prev) => prev.map((c) => ({ ...c, opening_debt: 0, manual_lock: false, manual_unlock: false })));
  };

  const restoreDemoData = async () => {
    if (import.meta.env.PROD) return;
    const seed = devSeeds || (await import('../data/localSeedFixtures'));
    setDevSeeds(seed);
    setStations(INITIAL_STATIONS);
    setStationHighWaterMark(computeStationHighWaterMark(INITIAL_STATIONS, 4));
    setStaffList(seed.INITIAL_STAFF);
    setRequests(seed.INITIAL_REQUESTS);
    setShiftLogs(seed.INITIAL_SHIFTS);
    setRawCustomers(seed.RAW_INITIAL_CREDIT_CUSTOMERS);
    setCreditTransactions(seed.INITIAL_CREDIT_TRANSACTIONS);
    setTankLogs(seed.INITIAL_TANK_LOGS);
    setTankerReceipts(seed.INITIAL_TANKER_RECEIPTS);
    setInternalSupplyLogs(seed.INITIAL_INTERNAL_SUPPLY_LOGS);
    setLubeInventory(seed.INITIAL_LUBE_INVENTORY);
    setTasks(seed.INITIAL_TASKS);
    setInventoryBatches(seed.INITIAL_INVENTORY_BATCHES);
    setPriceUpdates(seed.INITIAL_PRICE_UPDATES);
    setSupplierQuotes(seed.INITIAL_SUPPLIER_QUOTES);
    setPriceForecasts(seed.INITIAL_PRICE_FORECASTS);
    setMacroMarketData(seed.INITIAL_MACRO_MARKET);
    setOpeningBalances(seed.INITIAL_OPENING_BALANCES);
    setManualJournalEntries([]);
    setAdvanceSettlements(seed.INITIAL_ADVANCE_SETTLEMENTS);
    setSupplierPayments(seed.INITIAL_SUPPLIER_PAYMENTS);
    setXmlInputInvoices(seed.INITIAL_XML_INVOICES);
    setOutputInvoices(seed.INITIAL_OUTPUT_INVOICES);
    setVoucherCounters(INITIAL_VOUCHER_COUNTERS);
    setIssuedVouchers([]);
    setVoucherVault(seed.INITIAL_VOUCHER_VAULT);
    setMatchedDebtVouchers([101]);
    setBankReconciledIds([]);
    setFixedAssets(seed.INITIAL_FIXED_ASSETS);
    setCcdcTools(seed.INITIAL_CCDC_TOOLS);
    setItemsCatalog(INITIAL_ITEMS_CATALOG);
    setTankBaremTables(INITIAL_TANK_BAREM_TABLES);
    setPayrollRecords(seed.INITIAL_PAYROLL_RECORDS);
    setShareholderEquityLogs(seed.INITIAL_SHAREHOLDER_EQUITY_LOGS);
    setComplianceDocs(seed.INITIAL_COMPLIANCE_DOCS);
    setMaintenanceLogs(seed.INITIAL_MAINTENANCE_LOGS);
    setBankLoans(seed.INITIAL_BANK_LOANS);
    setAuditLogs(seed.INITIAL_AUDIT_LOGS);
    setAttendanceMatrices(seed.INITIAL_ATTENDANCE_MATRICES);
    setDailyReconciliations(seed.INITIAL_DAILY_RECONCILIATIONS);
    setSalesInvoices(seed.INITIAL_SALES_INVOICES);
    setSystemConfig(INITIAL_SYSTEM_CONFIG);
    setSupplierDiscountLogs(seed.INITIAL_SUPPLIER_DISCOUNT_LOGS);
    setMarketIntelCache(seed.INITIAL_MARKET_INTEL_CACHE);
    setGcsBulletins(seed.INITIAL_GCS_BULLETINS);
  };

  const fetchSupabaseData = async () => {
    if (!isSupabaseConfigured || !supabase) return;
    setLoadingData(true);
    try {
      const { data: stData } = await supabase.from('stations').select('*').order('id');
      if (stData && stData.length > 0) setStations(stData);
    } catch (err) {
      console.error('Lỗi đồng bộ Supabase:', err);
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    fetchSupabaseData();
  }, []);

  const visibleRequests = useMemo(() => {
    const enriched = (Array.isArray(requests) ? requests : []).map((r) => ({
      ...r,
      doc_status:
        r.doc_status ||
        (r.status === 'APPROVED'
          ? 'POSTED'
          : r.status === 'PENDING' || r.status === 'CHECKED'
          ? 'PENDING'
          : 'DRAFT'),
    }));
    if (!userProfile) return [];
    if (userProfile?.role_code === 'DIRECTOR' || userProfile?.role_code === 'ACCOUNTANT') return enriched;
    if (userProfile?.role_code === 'STATION_MGR') return enriched.filter((r) => r.station_id === userProfile?.station_id);
    return enriched.filter((r) => r.requester_email === userProfile?.email || r.station_id === null);
  }, [requests, userProfile]);

  const visibleShiftLogs = useMemo(() => {
    const enriched = (Array.isArray(shiftLogs) ? shiftLogs : []).map((s) => ({
      ...s,
      doc_status: s.doc_status || (s.bank_deposit_status === 'CONFIRMED' ? 'POSTED' : 'DRAFT'),
    }));
    if (!userProfile) return [];
    if (userProfile?.role_code === 'DIRECTOR' || userProfile?.role_code === 'ACCOUNTANT') return enriched;
    return enriched.filter((s) => sameStationId(s.station_id, userProfile?.station_id));
  }, [shiftLogs, userProfile]);

  const visibleCreditCustomers = useMemo(() => {
    if (userProfile?.role_code === 'STATION_MGR') {
      return creditCustomers.filter((c) => c.station_id === null || sameStationId(c.station_id, userProfile?.station_id));
    }
    return creditCustomers;
  }, [creditCustomers, userProfile]);

  const overLimitCount = useMemo(() => {
    return visibleCreditCustomers.filter((c) => {
      const ratio = c.credit_limit > 0 ? (c.current_debt / c.credit_limit) * 100 : 0;
      return c.is_locked || ratio >= 85;
    }).length;
  }, [visibleCreditCustomers]);

  const visibleTankLogs = useMemo(() => {
    const enriched = tankLogs.map(enrichTankMetrics);
    if (!userProfile) return [];
    if (userProfile?.role_code === 'DIRECTOR' || userProfile?.role_code === 'ACCOUNTANT') return enriched;
    return enriched.filter((t) => sameStationId(t.station_id, userProfile?.station_id));
  }, [tankLogs, userProfile]);

  const visibleTankerReceipts = useMemo(() => {
    if (userProfile?.role_code === 'DIRECTOR' || userProfile?.role_code === 'ACCOUNTANT') return tankerReceipts;
    return tankerReceipts.filter((r) => sameStationId(r.station_id, userProfile?.station_id));
  }, [tankerReceipts, userProfile]);

  const lossWarningStationsCount = useMemo(() => {
    const stationSet = new Set();
    visibleTankLogs.forEach((log) => {
      if (log.is_exceeded) stationSet.add(log.station_id);
    });
    return stationSet.size;
  }, [visibleTankLogs]);

  // Cảnh báo Mức tồn bồn Tối thiểu (Low-Tank Alert) theo min_threshold_percent (25%) hoặc số ngày bán < 2
  const lowTankAlerts = useMemo(() => {
    return tankBaremTables.map((barem) => {
      const logsForTank = tankLogs
        .filter(
          (tl) =>
            tl.station_code === barem.station_code &&
            (tl.fuel_type === barem.fuel_type ||
              (tl.tank_name && (tl.tank_name.includes(barem.fuel_type) || tl.tank_name === barem.tank_name)))
        )
        .sort((a, b) => (a.log_date < b.log_date ? 1 : -1));

      const latestLog = logsForTank[0] || null;
      const bookData = getTankBookBalance(barem.id);
      // Tồn kho phản ánh lượng nhập XML mới nhất đã ghi sổ
      const actualStock =
        bookData && bookData.imported > 0
          ? Number(bookData.bookBalance || 0)
          : latestLog
          ? Number(latestLog.actual_closing_liters || 0)
          : 0;
      const maxCap = Number(barem.max_capacity || 25000);
      const minPercent = Number(barem.min_threshold_percent || 25);
      const minThresholdLiters = Math.round(maxCap * (minPercent / 100));
      const currentPercent = maxCap > 0 ? Number(((actualStock / maxCap) * 100).toFixed(1)) : 0;

      const avgDailySales = Math.max(1, latestLog ? Number(latestLog.egas_sold_liters || 0) : 1000);
      const daysRemaining = Number((actualStock / avgDailySales).toFixed(1));

      // Báo động nếu tồn thực tế <= ngưỡng tối thiểu (25%) hoặc số ngày bán còn lại < 2 ngày
      const isLowStock = actualStock <= minThresholdLiters || daysRemaining < 2.0;

      return {
        baremId: barem.id,
        station_code: barem.station_code,
        station_name: barem.station_name,
        tank_name: barem.tank_name,
        fuel_type: barem.fuel_type,
        max_capacity: maxCap,
        min_threshold_percent: minPercent,
        min_threshold_liters: minThresholdLiters,
        actual_stock: actualStock,
        current_percent: currentPercent,
        avg_daily_sales: avgDailySales,
        days_remaining: daysRemaining,
        is_low_stock: isLowStock,
        latest_log_date: latestLog?.log_date || 'Chưa cập nhật',
      };
    });
  }, [tankBaremTables, tankLogs]);

  const lowTankAlertCount = useMemo(() => {
    return lowTankAlerts.filter((t) => t.is_low_stock).length;
  }, [lowTankAlerts]);

  const visibleTasks = useMemo(() => {
    if (userProfile?.role_code === 'DIRECTOR' || userProfile?.role_code === 'ACCOUNTANT') return tasks;
    if (userProfile?.role_code === 'STATION_MGR') {
      return tasks.filter((t) => t.station_id === userProfile?.station_id || t.assigned_to_email === userProfile?.email);
    }
    return tasks.filter((t) => t.assigned_to_email === userProfile?.email || t.station_id === null);
  }, [tasks, userProfile]);

  const updateMacroMopsConfig = (fuelType, field, value) => {
    setMacroMarketData((prev) => ({
      ...prev,
      mops_configs: { ...prev.mops_configs, [fuelType]: { ...prev.mops_configs[fuelType], [field]: Number(value) } },
    }));
  };

  const updateMacroUsdRate = (newRate, transferRate = null) => {
    const cleanSell = normalizeVndPrice(newRate, 25910);
    setMacroMarketData((prev) => ({
      ...prev,
      usd_vnd_rate: cleanSell,
      vcb_transfer_rate: transferRate ? normalizeVndPrice(transferRate, 25420) : cleanSell - 490,
    }));
  };

  const updateMacroE100Price = (newE100) => {
    setMacroMarketData((prev) => ({ ...prev, e100_price: Number(newE100 || 17380.85) }));
  };

  const updatePlattsTableItem = (itemKey, newPrice, newChange = null) => {
    const numPrice = Number(newPrice || 0);
    setMacroMarketData((prev) => {
      const currentList = prev.platts_table && prev.platts_table.length > 0 ? prev.platts_table : DEFAULT_PLATTS_TABLE;
      const nextTable = currentList.map((row) =>
        row.key === itemKey ? { ...row, price: numPrice, change: newChange !== null ? Number(newChange) : row.change } : row
      );
      const nextMops = { ...prev.mops_configs };
      if (itemKey === 'MG95') nextMops.RON95_III = { ...nextMops.RON95_III, mops_current_usd: numPrice };
      else if (itemKey === 'MG92') nextMops.E5_RON92 = { ...nextMops.E5_RON92, mops_current_usd: numPrice };
      else if (itemKey === 'DO_500PPM') nextMops.DO_005S = { ...nextMops.DO_005S, mops_current_usd: numPrice };
      return { ...prev, platts_table: nextTable, mops_configs: nextMops };
    });
  };

  const applyTaxPolicyPreset = async (presetMode) => {
    setMacroMarketData((prev) => {
      const nextConfigs = { ...prev.mops_configs };
      if (presetMode === 'NOV_2026_ZERO_TAX') {
        nextConfigs.RON95_III = { ...nextConfigs.RON95_III, import_tax_pct: 0, excise_tax_pct: 0, env_tax_vnd: 0, vat_tax_pct: 0, bog_fund_vnd: 600 };
        nextConfigs.E5_RON92 = { ...nextConfigs.E5_RON92, import_tax_pct: 0, excise_tax_pct: 0, env_tax_vnd: 0, vat_tax_pct: 0, bog_fund_vnd: 600 };
        nextConfigs.DO_005S = { ...nextConfigs.DO_005S, import_tax_pct: 0, excise_tax_pct: 0, env_tax_vnd: 0, vat_tax_pct: 0, bog_fund_vnd: 0 };
      } else if (presetMode === 'FLOOR_ENV_TAX') {
        nextConfigs.RON95_III = { ...nextConfigs.RON95_III, import_tax_pct: 5, excise_tax_pct: 10, env_tax_vnd: 2000, vat_tax_pct: 10, bog_fund_vnd: 0 };
        nextConfigs.E5_RON92 = { ...nextConfigs.E5_RON92, import_tax_pct: 5, excise_tax_pct: 8, env_tax_vnd: 1800, vat_tax_pct: 10, bog_fund_vnd: 0 };
        nextConfigs.DO_005S = { ...nextConfigs.DO_005S, import_tax_pct: 0, excise_tax_pct: 0, env_tax_vnd: 1000, vat_tax_pct: 10, bog_fund_vnd: 0 };
      } else if (presetMode === 'STANDARD_CEILING_TAX') {
        nextConfigs.RON95_III = { ...nextConfigs.RON95_III, import_tax_pct: 10, excise_tax_pct: 10, env_tax_vnd: 4000, vat_tax_pct: 10, bog_fund_vnd: 0 };
        nextConfigs.E5_RON92 = { ...nextConfigs.E5_RON92, import_tax_pct: 10, excise_tax_pct: 8, env_tax_vnd: 3800, vat_tax_pct: 10, bog_fund_vnd: 0 };
        nextConfigs.DO_005S = { ...nextConfigs.DO_005S, import_tax_pct: 0, excise_tax_pct: 0, env_tax_vnd: 2000, vat_tax_pct: 10, bog_fund_vnd: 0 };
      }
      return { ...prev, tax_policy_mode: presetMode, mops_configs: nextConfigs };
    });
  };

  const rolloverToNewThursdayCycle = async () => {
    setMacroMarketData((prev) => {
      const nextConfigs = {};
      Object.keys(prev.mops_configs).forEach((fuelKey) => {
        nextConfigs[fuelKey] = { ...prev.mops_configs[fuelKey], mops_prev_usd: prev.mops_configs[fuelKey].mops_current_usd };
      });
      return { ...prev, prev_vcb_sell_rate: prev.usd_vnd_rate, mops_configs: nextConfigs };
    });
  };

  const syncMacroToPricingAnalytics = async (calculatedMap) => {
    setPriceForecasts((prev) => {
      const next = { ...prev };
      Object.keys(calculatedMap).forEach((fuelKey) => {
        next[fuelKey] = { ...prev[fuelKey], singapore_platts_avg: calculatedMap[fuelKey].mopsCurrent, predicted_delta: calculatedMap[fuelKey].retailExpectedChange7d };
      });
      return next;
    });
  };

  const markRequestPrinted = (requestId) => {
    if (isSupabaseMode()) {
      markRequestPrintedRemote(requestId).catch(() => {});
    }
    setRequests((prev) => prev.map((r) => (r.id === requestId ? { ...r, is_printed: true } : r)));
  };

  // Upsert Đối tác vào Danh bạ Hợp nhất theo MST (tax_code) - NOTE 1
  const upsertPartnerByTaxCode = useCallback((rawInfo, roleType = 'CUSTOMER') => {
    if (!rawInfo) return null;
    const cleanTax = cleanTaxCode(rawInfo.tax_code || rawInfo.taxCode || rawInfo.seller_tax_code || rawInfo.buyer_tax_code || '');
    const partnerName = (rawInfo.name || rawInfo.company_name || rawInfo.seller_name || rawInfo.buyer_name || rawInfo.full_name || '').trim();
    if (!cleanTax && !partnerName) return null;

    let targetPartner = null;

    setPartners((prevList) => {
      const list = Array.isArray(prevList) ? [...prevList] : [...(devSeeds?.INITIAL_PARTNERS || [])];
      const existingIdx = list.findIndex((p) => {
        if (cleanTax && p.tax_code && cleanTaxCode(p.tax_code) === cleanTax) return true;
        if (partnerName && (p.full_name?.toLowerCase() === partnerName.toLowerCase() || p.company_name?.toLowerCase() === partnerName.toLowerCase())) return true;
        return false;
      });

      const isIncomingCustomer = roleType === 'CUSTOMER' || roleType === 'BOTH' || Boolean(rawInfo.is_customer);
      const isIncomingSupplier = roleType === 'SUPPLIER' || roleType === 'BOTH' || Boolean(rawInfo.is_supplier);

      if (existingIdx >= 0) {
        const existing = list[existingIdx];
        const hasCustomer = existing.is_customer || existing.partner_type === 'CUSTOMER' || existing.partner_type === 'BOTH' || isIncomingCustomer;
        const hasSupplier = existing.is_supplier || existing.partner_type === 'SUPPLIER' || existing.partner_type === 'BOTH' || isIncomingSupplier;
        const newType = (hasCustomer && hasSupplier) ? 'BOTH' : (hasSupplier ? 'SUPPLIER' : 'CUSTOMER');

        const canonicalCode = resolveCanonicalPartnerCode({
          tax_code: cleanTax || existing.tax_code,
          fallback_code: existing.partner_code,
          is_retail_pool: existing.partner_code === 'KH-LE',
        });
        const updated = {
          ...existing,
          partner_code: canonicalCode || existing.partner_code,
          tax_code: normalizeTaxCodeDisplay(cleanTax || existing.tax_code) || existing.tax_code,
          full_name: partnerName || existing.full_name || existing.company_name,
          company_name: partnerName || existing.company_name || existing.full_name,
          short_name: existing.short_name || generateShortPartnerName(partnerName || existing.full_name),
          address: rawInfo.address || existing.address || '',
          phone_number: rawInfo.phone_number || rawInfo.phone || existing.phone_number || '',
          contact_person: rawInfo.contact_person || existing.contact_person || '',
          partner_type: newType,
          is_customer: hasCustomer,
          is_supplier: hasSupplier,
        };
        list[existingIdx] = updated;
        targetPartner = updated;
        return list;
      } else {
        const pType = (isIncomingCustomer && isIncomingSupplier) ? 'BOTH' : (isIncomingSupplier ? 'SUPPLIER' : 'CUSTOMER');
        const prefix = pType === 'BOTH' ? 'DT' : (pType === 'SUPPLIER' ? 'NCC' : 'KH');
        const codeSuffix = cleanTax ? cleanTax.slice(-4) : String(Date.now()).slice(-4);
        const displayTax = normalizeTaxCodeDisplay(cleanTax);
        const autoCode = resolveCanonicalPartnerCode({
          tax_code: displayTax,
          fallback_code: rawInfo.partner_code || rawInfo.customer_code || `${prefix}-${codeSuffix}`,
        });
        const newPartner = {
          id: Date.now() + Math.floor(Math.random() * 1000),
          partner_code: autoCode,
          short_name: rawInfo.short_name || generateShortPartnerName(partnerName),
          full_name: partnerName,
          company_name: partnerName,
          tax_code: displayTax || cleanTax,
          partner_type: pType,
          is_customer: isIncomingCustomer,
          is_supplier: isIncomingSupplier,
          address: rawInfo.address || '',
          phone_number: rawInfo.phone_number || rawInfo.phone || '',
          contact_person: rawInfo.contact_person || '',
          opening_debit_131: Number(rawInfo.opening_debit_131 || rawInfo.opening_debt || 0),
          opening_credit_331: Number(rawInfo.opening_credit_331 || 0),
          opening_debt: Number(rawInfo.opening_debt || rawInfo.opening_debit_131 || 0),
          credit_limit: Number(rawInfo.credit_limit || 0),
          credit_limit_liters: Number(rawInfo.credit_limit_liters || 0),
          payment_term_days: Number(rawInfo.payment_term_days || 15),
          allowed_plates: rawInfo.allowed_plates || '',
          is_active: true,
        };
        list.push(newPartner);
        targetPartner = newPartner;
        return list;
      }
    });

    if (isSupabaseMode() && userProfile?.company_id && targetPartner) {
      upsertPartnerDbRemote({ companyId: userProfile.company_id, partner: targetPartner }).catch(() => {});
    }

    return targetPartner;
  }, [userProfile?.company_id]);

  // Nghiệp vụ Bù trừ Công nợ 2 chiều (331 / 131) sinh phiếu NVK - NOTE 1
  const offsetPartnerDebt = useCallback(
    async ({ partnerId, offsetAmount, offsetDate = getTodayVN(), note = '' }, currentUser) => {
      const role = currentUser?.role_code || userProfile?.role_code;
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền thực hiện Bù trừ công nợ 331/131!' };
      }

      if (isPeriodLocked(offsetDate)) {
        return { success: false, message: `Kỳ kế toán ngày ${offsetDate} đã bị khóa sổ!` };
      }

      const numAmount = Math.round(Number(offsetAmount || 0));
      if (numAmount <= 0) {
        return { success: false, message: 'Số tiền bù trừ công nợ phải lớn hơn 0!' };
      }

      const pList = Array.isArray(partners) ? partners : [];
      const partner = pList.find((p) => String(p.id) === String(partnerId) || p.partner_code === partnerId);
      if (!partner) {
        return { success: false, message: 'Không tìm thấy đối tác trong danh bạ!' };
      }

      const now = new Date();
      const yy = String(now.getFullYear()).slice(-2);
      const mm = String(now.getMonth() + 1).padStart(2, '0');
      const seq = ((voucherVault || []).filter((v) => (v.voucher_no || '').startsWith(`NVK-${yy}${mm}`)).length) + 1;
      const voucherNo = `NVK-${yy}${mm}-${String(seq).padStart(4, '0')}`;
      const partnerDisplayName = partner.short_name || partner.full_name || partner.company_name;
      const desc = note || `Bù trừ công nợ giữa Nợ 331 và Có 131 đối tác ${partnerDisplayName}`;

      const journalEntry = {
        id: `je-nvk-offset-${Date.now()}`,
        entry_date: offsetDate,
        voucher_no: voucherNo,
        source_module: 'Bù trừ công nợ 331/131',
        station_code: 'TOAN_CTY',
        description: desc,
        debit_account: '331',
        credit_account: '131',
        amount: numAmount,
        partner_id: partner.partner_code || partner.id,
        partner_name: partnerDisplayName,
        customer_id: partner.id,
        doc_status: 'POSTED',
        is_auto: true,
      };

      const newVoucher = {
        id: `vv-nvk-${Date.now()}`,
        voucher_no: voucherNo,
        voucher_type: 'NVK',
        voucher_date: offsetDate,
        station_id: 'ALL',
        partner_name: partnerDisplayName,
        partner_address: partner.address || '',
        partner_tax_code: partner.tax_code || '',
        reason: desc,
        amount: numAmount,
        debit_acc: '331',
        credit_acc: '131',
        doc_status: 'POSTED',
        created_by: currentUser?.full_name || userProfile?.full_name || 'Kế toán trưởng',
        note: `Bù trừ đối ứng 2 chiều 331-131 số tiền ${numAmount.toLocaleString('vi-VN')} đ`,
      };

      if (isSupabaseMode()) {
        const glRes = await postPeriodOrAdjustmentVoucherRemote({
          voucherType: 'NVK',
          voucherDate: offsetDate,
          description: desc,
          partnerId: partner.id,
          partnerName: partnerDisplayName,
          isAuto: true,
          sourceModule: 'OFFSET_PARTNER_DEBT',
          idempotencyKey: `offset-331-131:${partner.id}:${offsetDate}:${numAmount}`,
          stations,
          partners,
          b2bCustomers: rawCustomers,
          lines: [{ debit_account: '331', credit_account: '131', amount: numAmount, description: desc, partner_id: partner.id, partner_name: partnerDisplayName }],
        });
        if (glRes?.error) return { success: false, message: `Lỗi ghi sổ bù trừ công nợ lên Supabase: ${glRes.error}` };
        await saveVoucherToVault(
          {
            voucher_no: glRes?.data?.voucher_no || voucherNo,
            voucher_type: 'NVK',
            voucher_date: offsetDate,
            station_id: 'ALL',
            partner_name: partnerDisplayName,
            partner_address: partner.address || '',
            partner_tax_code: partner.tax_code || '',
            reason: desc,
            debit_account: '331',
            credit_account: '131',
            amount: numAmount,
            doc_status: 'POSTED',
          },
          currentUser || userProfile
        );
        await refreshAccountingPeriod({ silent: true });
      } else {
        setManualJournalEntries((prev) => [journalEntry, ...(Array.isArray(prev) ? prev : [])]);
        setVoucherVault((prev) => [newVoucher, ...(Array.isArray(prev) ? prev : [])]);
      }

      // Ghi nhận giảm nợ trên creditTransactions nếu có khách hàng tương ứng
      const matchingCust = (rawCustomers || []).find((c) => c.customer_code === partner.partner_code || (c.tax_code && c.tax_code === partner.tax_code));
      if (matchingCust) {
        setCreditTransactions((prev) => [
          computeTransactionRecord({
            id: Date.now() + 999,
            customer_id: matchingCust.id,
            customer_code: matchingCust.customer_code,
            company_name: matchingCust.company_name,
            station_id: matchingCust.station_id || 1,
            station_code: matchingCust.station_name || 'HSP-CH01',
            seller_name: currentUser?.full_name || userProfile?.full_name || 'Kế toán Tổng hợp',
            receiver_name: partnerDisplayName,
            tx_type: 'PAYMENT',
            fuel_type: '-',
            volume_liters: 0,
            unit_price: 0,
            amount: -numAmount,
            vehicle_plate: '-',
            voucher_code: voucherNo,
            invoice_code: voucherNo,
            recorded_by_name: currentUser?.full_name || userProfile?.full_name || 'Kế toán',
            tx_date: offsetDate,
            note: desc,
          }),
          ...(Array.isArray(prev) ? prev : []),
        ]);
      }

      logAuditEvent({
        action: 'OFFSET_PARTNER_DEBT',
        action_name: 'Bù trừ công nợ 331/131',
        module: 'CreditManagement',
        target_id: voucherNo,
        target_name: partnerDisplayName,
        details: `Lập chứng từ ${voucherNo}: Nợ 331 / Có 131 số tiền ${numAmount.toLocaleString('vi-VN')} ₫`,
      });

      return {
        success: true,
        voucherNo,
        amount: numAmount,
        message: `Đã lập chứng từ bù trừ công nợ ${voucherNo} (Nợ 331 / Có 131: ${numAmount.toLocaleString('vi-VN')} đ) thành công!`,
      };
    },
    [partners, voucherVault, isPeriodLocked, userProfile, rawCustomers, setManualJournalEntries, setVoucherVault, setCreditTransactions, logAuditEvent]
  );

  // Rollback quyết toán tạm ứng (TK 141) - NOTE 2
  const rollbackAdvanceSettlement = useCallback(
    async (settlementCodeOrVoucherNo, currentUser) => {
      const role = currentUser?.role_code || userProfile?.role_code;
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền hủy quyết toán tạm ứng!' };
      }
      const stl = (advanceSettlements || []).find(
        (s) => s.settlement_code === settlementCodeOrVoucherNo || s.voucher_no === settlementCodeOrVoucherNo || s.id === settlementCodeOrVoucherNo
      );
      if (!stl) return { success: false, message: 'Không tìm thấy hồ sơ quyết toán tạm ứng!' };
      if (isPeriodLocked(stl.settlement_date)) {
        return { success: false, message: `Kỳ kế toán ngày ${stl.settlement_date} đã bị khóa sổ!` };
      }

      const vNo = stl.voucher_no || stl.settlement_code;
      setAdvanceSettlements((prev) => (prev || []).filter((s) => s.settlement_code !== stl.settlement_code && s.id !== stl.id));
      setManualJournalEntries((prev) => (prev || []).filter((e) => e.voucher_no !== vNo && e.source_ref_id !== stl.settlement_code));
      setVoucherVault((prev) => (prev || []).filter((v) => v.voucher_no !== vNo));

      // Mở lại trạng thái phiếu đề nghị tạm ứng nếu có
      if (stl.advance_request_id || stl.advance_request_code) {
        setRequests((prev) =>
          (prev || []).map((r) =>
            r.id === stl.advance_request_id || r.request_code === stl.advance_request_code
              ? { ...r, is_settled: false, settlement_code: null }
              : r
          )
        );
      }

      logAuditEvent({
        action: 'ROLLBACK_ADVANCE_SETTLEMENT',
        action_name: 'Hủy/Rollback quyết toán tạm ứng',
        module: 'Accounting',
        target_id: stl.settlement_code,
        target_name: stl.employee_name,
        details: `Hủy quyết toán ${stl.settlement_code}, phục hồi trạng thái tạm ứng ${stl.advance_request_code}`,
      });

      return { success: true, message: `Đã hủy quyết toán tạm ứng ${stl.settlement_code} và rollback bút toán thành công!` };
    },
    [advanceSettlements, isPeriodLocked, userProfile, setAdvanceSettlements, setManualJournalEntries, setVoucherVault, setRequests, logAuditEvent]
  );

  // Rollback Chiết khấu sản lượng B2B (TK 5211) - NOTE 2
  const rollbackB2BVolumeDiscount = useCallback(
    async (voucherNo, currentUser) => {
      const role = currentUser?.role_code || userProfile?.role_code;
      if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) {
        return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền hủy chiết khấu 5211!' };
      }
      const entry = (manualJournalEntries || []).find((e) => e.voucher_no === voucherNo);
      if (entry && isPeriodLocked(entry.entry_date)) {
        return { success: false, message: `Kỳ kế toán ngày ${entry.entry_date} đã bị khóa sổ!` };
      }

      setManualJournalEntries((prev) => (prev || []).filter((e) => e.voucher_no !== voucherNo));
      setCreditTransactions((prev) => (prev || []).filter((tx) => tx.voucher_code !== voucherNo && tx.invoice_code !== voucherNo));
      setVoucherVault((prev) => (prev || []).filter((v) => v.voucher_no !== voucherNo));

      logAuditEvent({
        action: 'ROLLBACK_B2B_VOLUME_DISCOUNT',
        action_name: 'Hủy/Rollback chiết khấu sản lượng 5211',
        module: 'CreditManagement',
        target_id: voucherNo,
        target_name: 'Chiết khấu B2B TK 5211',
        details: `Đã hủy ghi sổ chiết khấu ${voucherNo}, xóa bút toán và phục hồi công nợ 131`,
      });

      return { success: true, message: `Đã hủy và rollback chiết khấu ${voucherNo} thành công!` };
    },
    [manualJournalEntries, isPeriodLocked, userProfile, setManualJournalEntries, setCreditTransactions, setVoucherVault, logAuditEvent]
  );

  // Xóa trắng dữ liệu giao dịch về 0 bảo toàn 100% cấu hình (CHỈ dùng ở Local/Dev khi chưa khóa sổ)
  const wipeOperationalTransactions = useCallback(() => {
    const wipeCheck = canWipeOperationalData({
      actor: userProfile,
      isProd: Boolean(typeof import.meta !== 'undefined' && import.meta.env?.PROD),
      dataMode: getDataMode(),
      accountingLockDate,
    });
    if (!wipeCheck.allowed) {
      logAuditEvent({
        action: 'WIPE_OPERATIONAL_BLOCKED',
        action_name: 'Chặn xóa trắng dữ liệu giao dịch',
        module: 'Settings',
        target_id: 'ALL_TX',
        target_name: 'Toàn bộ giao dịch vận hành',
        details: wipeCheck.error,
      });
      return { success: false, message: wipeCheck.error };
    }

    // Ghi Audit Log TRƯỚC khi xóa dữ liệu; TUYỆT ĐỐI KHÔNG reset batchVoucherSeqRef
    logAuditEvent({
      action: 'WIPE_OPERATIONAL_TRANSACTIONS',
      action_name: 'Xóa trắng dữ liệu giao dịch về 0',
      module: 'Settings',
      target_id: 'ALL_TX',
      target_name: 'Toàn bộ giao dịch vận hành',
      details: 'Ghi nhận trước khi xóa sạch chứng từ vận hành cục bộ; bảo toàn bộ đếm số chứng từ và cấu hình.',
    });

    setRequests([]);
    setShiftLogs([]);
    setCreditTransactions([]);
    setTankLogs([]);
    setTankerReceipts([]);
    setInternalSupplyLogs([]);
    setInventoryBatches([]);
    setTasks([]);
    setManualJournalEntries([]);
    setAdvanceSettlements([]);
    setSupplierPayments([]);
    setXmlInputInvoices([]);
    setOutputInvoices([]);
    setIssuedVouchers([]);
    setVoucherVault([]);
    setCashCountLogs([]);
    setMatchedDebtVouchers([]);
    setBankReconciledIds([]);
    setShareholderEquityLogs([]);
    setComplianceDocs([]);
    setMaintenanceLogs([]);
    setBankLoans([]);
    setAttendanceMatrices({});
    setMonthlyClosingSteps({});
    setSalesInvoices([]);
    setDailyReconciliations([]);
    setTankDeliveries([]);
    setCashDeposits([]);
    setPurchaseInvoices([]);
    setOfficeCostAllocationConfig({ method: 'LITERS', periodMonth: '2026-11', lastRun: null, allocations: [] });

    return { success: true, message: 'Đã xóa trắng toàn bộ dữ liệu giao dịch vận hành về 0 thành công!' };
  }, [userProfile, accountingLockDate, setRequests, setShiftLogs, setCreditTransactions, setTankLogs, setTankerReceipts, setInternalSupplyLogs, setInventoryBatches, setTasks, setManualJournalEntries, setAdvanceSettlements, setSupplierPayments, setXmlInputInvoices, setOutputInvoices, setIssuedVouchers, setVoucherVault, setMatchedDebtVouchers, setBankReconciledIds, setShareholderEquityLogs, setComplianceDocs, setMaintenanceLogs, setBankLoans, setAttendanceMatrices, setSalesInvoices, setDailyReconciliations, setTankDeliveries, setCashDeposits, setPurchaseInvoices, setOfficeCostAllocationConfig, logAuditEvent]);

  // Nạp bộ dữ liệu kiểm thử 1 tháng chuẩn (Tháng 11/2026) - NOTE 3
  const loadStandardTestDataset = useCallback((dataset) => {
    if (import.meta.env.PROD || isSupabaseMode()) {
      return { success: false, message: 'Bị chặn ở môi trường Production / Supabase để bảo vệ dữ liệu thật.' };
    }
    if (!dataset) return { success: false, message: 'Dữ liệu không hợp lệ!' };
    if (dataset.stations) setStations(dataset.stations);
    if (dataset.staffList) setStaffList(dataset.staffList);
    if (dataset.requests) setRequests(dataset.requests);
    if (dataset.shiftLogs) setShiftLogs(dataset.shiftLogs);
    if (dataset.rawCustomers) setRawCustomers(dataset.rawCustomers);
    if (dataset.partners) setPartners(dataset.partners);
    if (dataset.creditTransactions) setCreditTransactions(dataset.creditTransactions);
    if (dataset.tankLogs) setTankLogs(dataset.tankLogs);
    if (dataset.tankerReceipts) setTankerReceipts(dataset.tankerReceipts);
    if (dataset.internalSupplyLogs) setInternalSupplyLogs(dataset.internalSupplyLogs);
    if (dataset.lubeInventory) setLubeInventory(dataset.lubeInventory);
    if (dataset.openingBalances) setOpeningBalances(dataset.openingBalances);
    if (dataset.manualJournalEntries) setManualJournalEntries(dataset.manualJournalEntries);
    if (dataset.advanceSettlements) setAdvanceSettlements(dataset.advanceSettlements);
    if (dataset.supplierPayments) setSupplierPayments(dataset.supplierPayments);
    if (dataset.xmlInputInvoices) setXmlInputInvoices(dataset.xmlInputInvoices);
    if (dataset.voucherVault) setVoucherVault(dataset.voucherVault);
    if (dataset.salesInvoices) setSalesInvoices(dataset.salesInvoices);
    if (dataset.tankDeliveries) setTankDeliveries(dataset.tankDeliveries);
    if (dataset.cashDeposits) setCashDeposits(dataset.cashDeposits);
    if (dataset.dailyReconciliations) setDailyReconciliations(dataset.dailyReconciliations);
    if (dataset.purchaseInvoices) setPurchaseInvoices(dataset.purchaseInvoices);
    if (dataset.systemConfig) setSystemConfig(dataset.systemConfig);

    logAuditEvent({
      action: 'LOAD_STANDARD_TEST_DATASET',
      action_name: 'Nạp bộ dữ liệu kiểm thử 1 tháng chuẩn',
      module: 'Settings',
      target_id: 'NOV_2026_CLOSED',
      target_name: 'Bộ dữ liệu chuẩn Tháng 11/2026',
      details: 'Đã nạp thành công bộ dữ liệu chuẩn 1 tháng (2 trạm, 4 mặt hàng xăng dầu + nhớt, cân đối B01-DN & 7/7 chốt chặn).',
    });

    return { success: true, message: 'Đã nạp thành công bộ dữ liệu mẫu 1 tháng chuẩn (Tháng 11/2026)!' };
  }, [setStations, setStaffList, setRequests, setShiftLogs, setRawCustomers, setPartners, setCreditTransactions, setTankLogs, setTankerReceipts, setInternalSupplyLogs, setLubeInventory, setOpeningBalances, setManualJournalEntries, setAdvanceSettlements, setSupplierPayments, setXmlInputInvoices, setVoucherVault, setSalesInvoices, setTankDeliveries, setCashDeposits, setDailyReconciliations, setPurchaseInvoices, setSystemConfig, logAuditEvent]);

  const createCreditCustomer = async (payload) => {
    const stObj = stations.find((s) => sameStationId(s.id, payload.station_id));
    const partnerType = String(payload.partner_type || 'CUSTOMER').trim().toUpperCase();
    const cleanTax = normalizeTaxCodeDisplay(payload.tax_code || '');
    const rawCode =
      String(payload.customer_code || payload.partner_code || '').trim().toUpperCase() ||
      `KH-B2B-${Date.now().toString().slice(-6)}`;
    const resolvedCode = resolveCanonicalPartnerCode({
      tax_code: cleanTax,
      fallback_code: rawCode,
      is_retail_pool: Boolean(payload.is_retail_pool) || rawCode === 'KH-LE',
    });

    if (isSupabaseMode()) {
      const { customer, partner } = await saveB2bCustomerWithPartnerRemote({
        ...payload,
        tax_code: cleanTax || payload.tax_code || '',
        company_id: userProfile?.company_id,
        station_id: stObj ? stObj.id : payload.station_id || null,
        customer_code: resolvedCode,
        company_name: payload.company_name || payload.name,
        partner_type: partnerType,
      });
      if (partner) {
        setPartners((prev) => [
          partner,
          ...(Array.isArray(prev) ? prev.filter((p) => p.id !== partner.id && p.partner_code !== partner.partner_code) : []),
        ]);
      }
      if (customer) {
        const enriched = {
          ...customer,
          station_name: stObj ? stObj.station_name : 'Toàn hệ thống trạm',
          sales_owner_name: payload.sales_owner_name || userProfile?.full_name || '',
        };
        setRawCustomers((prev) => [
          enriched,
          ...(Array.isArray(prev) ? prev.filter((c) => c.id !== enriched.id && c.customer_code !== enriched.customer_code) : []),
        ]);
        return enriched;
      }
      return partner;
    }

    const newCust = {
      id: Date.now(),
      customer_code: resolvedCode,
      company_name: payload.company_name,
      tax_code: payload.tax_code || '',
      address: payload.address || '',
      contact_person: payload.contact_person || '',
      phone_number: payload.phone_number || '',
      station_id: stObj ? stObj.id : null,
      station_name: stObj ? stObj.station_name : 'Toàn hệ thống trạm',
      sales_owner_name: payload.sales_owner_name || userProfile?.full_name || '',
      credit_limit: Number(payload.credit_limit || 50000000),
      credit_limit_liters: Number(payload.credit_limit_liters || 0),
      opening_debt: Number(payload.opening_debt || 0),
      payment_term_days: Number(payload.payment_term_days || 15),
      allowed_plates: payload.allowed_plates || '',
      is_retail_pool: Boolean(payload.is_retail_pool),
    };
    setRawCustomers((prev) => [newCust, ...prev]);
    upsertPartnerByTaxCode({
      tax_code: newCust.tax_code,
      name: newCust.company_name,
      partner_code: newCust.customer_code,
      address: newCust.address,
      phone_number: newCust.phone_number,
      contact_person: newCust.contact_person,
      opening_debit_131: newCust.opening_debt,
      credit_limit: newCust.credit_limit,
      is_customer: true,
    }, 'CUSTOMER');
    return newCust;
  };

  const updateCreditCustomer = async (customerId, payload) => {
    const stObj = stations.find((s) => sameStationId(s.id, payload.station_id));
    if (isSupabaseMode()) {
      const existing = (rawCustomers || []).find((c) => c.id === customerId || String(c.id) === String(customerId));
      const existingPartner = (partners || []).find((p) => p.id === customerId || String(p.id) === String(customerId));
      const isSupplierOnlyRecord = !existing && Boolean(existingPartner);
      const targetPartnerType = String(
        payload.partner_type || existing?.partner_type || existingPartner?.partner_type || 'CUSTOMER'
      )
        .trim()
        .toUpperCase();

      const cleanTax = normalizeTaxCodeDisplay(
        payload.tax_code !== undefined ? payload.tax_code : (existing?.tax_code || existingPartner?.tax_code || '')
      );
      const nextCanonicalCode = resolveCanonicalPartnerCode({
        tax_code: cleanTax,
        fallback_code: payload.customer_code || existing?.customer_code || existingPartner?.partner_code,
        is_retail_pool: existing?.customer_code === 'KH-LE',
      });

      const { customer, partner } = await saveB2bCustomerWithPartnerRemote({
        ...(existing || existingPartner || {}),
        ...payload,
        tax_code: cleanTax || '',
        id: existing ? existing.id : undefined,
        partner_id: existing?.partner_id || existingPartner?.id || payload.partner_id || null,
        company_id: userProfile?.company_id,
        station_id: payload.station_id !== undefined ? (stObj ? stObj.id : null) : (existing?.station_id || existingPartner?.station_id || null),
        customer_code: nextCanonicalCode,
        partner_type: targetPartnerType,
      });
      if (partner) {
        setPartners((prev) =>
          (Array.isArray(prev) ? prev : []).some((p) => p.id === partner.id)
            ? prev.map((p) => (p.id === partner.id ? partner : p))
            : [partner, ...(Array.isArray(prev) ? prev : [])]
        );
      }
      if (customer) {
        const enriched = {
          ...customer,
          station_name: stObj ? stObj.station_name : existing?.station_name || 'Toàn hệ thống trạm',
        };
        setRawCustomers((prev) =>
          (Array.isArray(prev) ? prev : []).some((c) => c.id === enriched.id || String(c.id) === String(customerId))
            ? prev.map((c) => (c.id === enriched.id || String(c.id) === String(customerId) ? enriched : c))
            : [enriched, ...(Array.isArray(prev) ? prev : [])]
        );
      } else if (existing && targetPartnerType === 'SUPPLIER') {
        // Nếu chuyển từ Khách hàng sang chỉ Nhà cung cấp -> gỡ khỏi danh sách b2b_customers
        await deleteOrArchiveB2bCustomerRemote({
          companyId: userProfile?.company_id,
          customerId: existing.id,
          archiveOnly: false,
        }).catch(() => {});
        setRawCustomers((prev) => prev.filter((c) => c.id !== existing.id));
      }
      return customer || partner || (isSupplierOnlyRecord ? existingPartner : null);
    }

    setRawCustomers((prev) =>
      prev.map((c) => {
        if (c.id === customerId || String(c.id) === String(customerId)) {
          return {
            ...c,
            ...payload,
            customer_code: c.customer_code === 'KH-LE' ? 'KH-LE' : payload.customer_code || c.customer_code,
            is_retail_pool: c.customer_code === 'KH-LE' ? true : Boolean(payload.is_retail_pool !== undefined ? payload.is_retail_pool : c.is_retail_pool),
            station_id: payload.station_id !== undefined ? (stObj ? stObj.id : null) : c.station_id,
            station_name: payload.station_id !== undefined ? (stObj ? stObj.station_name : 'Toàn hệ thống trạm') : c.station_name,
            credit_limit: Number(payload.credit_limit !== undefined ? payload.credit_limit : c.credit_limit || 0),
            credit_limit_liters: Number(payload.credit_limit_liters !== undefined ? payload.credit_limit_liters : c.credit_limit_liters || 0),
            payment_term_days: Number(payload.payment_term_days !== undefined ? payload.payment_term_days : c.payment_term_days || 15),
          };
        }
        return c;
      })
    );
  };

  const deleteCreditCustomer = async (customerId, options = {}) => {
    const target = rawCustomers.find((c) => c.id === customerId || String(c.id) === String(customerId));
    const partnerTarget = !target
      ? (partners || []).find((p) => p.id === customerId || String(p.id) === String(customerId))
      : null;
    if (target && (target.customer_code === 'KH-LE' || target.is_retail_pool)) {
      return { success: false, inUse: true, message: 'Không thể xóa bản ghi hệ thống [KH-LE] Khách hàng bán lẻ vãng lai!' };
    }

    const entityKey =
      target?.tax_code ||
      target?.customer_code ||
      partnerTarget?.tax_code ||
      partnerTarget?.partner_code ||
      customerId;
    const usage = checkEntityUsage('PARTNER', entityKey, {
      creditTransactions,
      salesInvoices,
      purchaseInvoices,
      allJournalEntries,
      shiftLogs,
    });

    if (usage.inUse && !options.forceArchive) {
      return {
        success: false,
        inUse: true,
        message: `Đối tác này đã phát sinh ${usage.count} chứng từ trong hệ thống (${usage.modules.join(', ')}). Không thể xóa cứng để bảo vệ tính toàn vẹn sổ sách!`,
        usage,
      };
    }

    if (partnerTarget && !target) {
      if (isSupabaseMode()) {
        await deleteOrArchivePartnerRemote({
          companyId: userProfile?.company_id,
          partnerId: partnerTarget.id,
          archiveOnly: Boolean(usage.inUse && options.forceArchive),
        });
      }
      setPartners((prev) =>
        usage.inUse && options.forceArchive
          ? prev.map((p) => (p.id === partnerTarget.id ? { ...p, is_active: false } : p))
          : prev.filter((p) => p.id !== partnerTarget.id)
      );
      return { success: true, archived: Boolean(usage.inUse && options.forceArchive) };
    }

    if (usage.inUse && options.forceArchive) {
      if (isSupabaseMode()) {
        await deleteOrArchiveB2bCustomerRemote({
          companyId: userProfile?.company_id,
          customerId,
          archiveOnly: true,
        });
      }
      setRawCustomers((prev) =>
        prev.map((c) =>
          c.id === customerId || String(c.id) === String(customerId)
            ? { ...c, is_active: false, is_locked: true, archived_at: getTodayVN() }
            : c
        )
      );
      return { success: true, archived: true };
    }

    if (isSupabaseMode()) {
      await deleteOrArchiveB2bCustomerRemote({
        companyId: userProfile?.company_id,
        customerId,
        archiveOnly: false,
      });
      if (target?.partner_id) {
        await deleteOrArchivePartnerRemote({
          companyId: userProfile?.company_id,
          partnerId: target.partner_id,
          archiveOnly: false,
        }).catch(() => {});
        setPartners((prev) => prev.filter((p) => p.id !== target.partner_id));
      }
    }
    setRawCustomers((prev) => prev.filter((c) => c.id !== customerId && String(c.id) !== String(customerId)));
    return { success: true };
  };

  const restoreCreditCustomer = async (customerId) => {
    if (isSupabaseMode()) {
      await deleteOrArchiveB2bCustomerRemote({
        companyId: userProfile?.company_id,
        customerId,
        restoreOnly: true,
      });
    }
    setRawCustomers((prev) =>
      prev.map((c) =>
        c.id === customerId || String(c.id) === String(customerId)
          ? { ...c, is_active: true, is_locked: false, archived_at: null }
          : c
      )
    );
    return { success: true };
  };

  // recordCreditTransaction & toggleCustomerLock được ủy quyền qua createAccountingBccActions (bccSettlementService.js)

  const importDailyExcelReport = async (payload) => {
    await createShiftLog(payload);
  };

  const migrateAllPartnerCodesToTaxCode = async () => {
    if (isSupabaseMode()) {
      const res = await migratePartnerCodesToTaxCodeRemote({
        companyId: userProfile?.company_id,
        openingBalances,
      });
      if (res.updatedOpeningPartners && userProfile?.company_id) {
        const nextOb = {
          ...openingBalances,
          partners: res.updatedOpeningPartners,
        };
        setRawOpeningBalances(nextOb);
        await patchSystemConfigExtraRemote({
          companyId: userProfile.company_id,
          patch: { opening_balances: nextOb },
          userId: userProfile?.id || null,
        });
      }
      await Promise.all([
        refreshStationInfrastructure(userProfile?.company_id),
        refreshAccountingPeriod({ silent: true }),
      ]);
      logAuditEvent({
        action: 'MIGRATE_PARTNER_CODES_TO_TAX_CODE',
        action_name: 'Chuẩn hóa toàn bộ Mã KH & NCC sang Mã số thuế (MST)',
        module: 'CUSTOMER_DIRECTORY',
        actor: userProfile?.full_name || 'Kế toán trưởng',
        details: `Cập nhật ${res.updatedPartners} đối tác (partners), ${res.updatedCustomers} KH B2B (b2b_customers), ${res.updatedOpeningCount} dòng công nợ ĐK sang MST.`,
      });
      return res;
    }

    let updatedCustomers = 0;
    let updatedPartners = 0;
    let updatedOpeningCount = 0;
    setRawCustomers((prev) =>
      (Array.isArray(prev) ? prev : []).map((c) => {
        if (!c || c.is_retail_pool || c.customer_code === 'KH-LE') return c;
        const cleanTax = normalizeTaxCodeDisplay(c.tax_code || '');
        if (!isValidTaxCodeForPartnerCode(cleanTax) || c.customer_code === cleanTax) return c;
        updatedCustomers += 1;
        return { ...c, customer_code: cleanTax, tax_code: cleanTax };
      })
    );
    setPartners((prev) =>
      (Array.isArray(prev) ? prev : []).map((p) => {
        if (!p || p.partner_code === 'KH-LE') return p;
        const cleanTax = normalizeTaxCodeDisplay(p.tax_code || '');
        if (!isValidTaxCodeForPartnerCode(cleanTax) || p.partner_code === cleanTax) return p;
        updatedPartners += 1;
        return { ...p, partner_code: cleanTax, tax_code: cleanTax };
      })
    );
    if (Array.isArray(openingBalances?.partners)) {
      const nextPartnersOb = openingBalances.partners.map((row) => {
        const cleanTax = normalizeTaxCodeDisplay(row?.tax_code || '');
        if (!isValidTaxCodeForPartnerCode(cleanTax)) return row;
        if (row.partner_code === cleanTax && row.partner_id === cleanTax) return row;
        updatedOpeningCount += 1;
        return { ...row, tax_code: cleanTax, partner_code: cleanTax, partner_id: cleanTax };
      });
      setRawOpeningBalances({ ...openingBalances, partners: nextPartnersOb });
    }
    return { ok: true, updatedPartners, updatedCustomers, updatedOpeningCount, errors: [] };
  };

  // createCreditCustomer, updateCreditCustomer above — export migrateAllPartnerCodesToTaxCode in Provider
  const createTankLogPlaceholder = null; void createTankLogPlaceholder;

  const importLubeStock = async ({ lube_id, add_qty }) => {
    const qty = Number(add_qty || 0);
    if (qty <= 0) return;
    const nextList = (Array.isArray(lubeInventory) ? lubeInventory : []).map((item) => {
      if (String(item.id) !== String(lube_id)) return item;
      const nextImported = Number(item.imported_qty || 0) + qty;
      return {
        ...item,
        imported_qty: nextImported,
        closing_qty: Number(item.opening_qty || 0) + nextImported - Number(item.sold_qty || 0),
      };
    });
    setLubeInventory(nextList);
    if (isSupabaseMode() && userProfile?.company_id) {
      await patchSystemConfigExtraRemote({
        companyId: userProfile.company_id,
        patch: { lube_inventory: nextList },
        userId: userProfile?.id || null,
      });
    }
  };

  // addSupplierQuote được ủy quyền qua createAdminComplianceActions (adminComplianceService.js)

  const updatePriceForecast = (fuelType, field, value) => {
    setPriceForecasts((prev) => ({ ...prev, [fuelType]: { ...prev[fuelType], [field]: Number(value) } }));
  };

  const confirmTankerPurchaseOrder = async ({ quote, station_id, volume_liters }) => {
    const stObj =
      stations.find((s) => sameStationId(s.id, station_id)) ||
      (!isSupabaseMode() ? INITIAL_STATIONS[0] : stations[0] || { id: station_id, station_code: '' });
    const vol = Number(volume_liters || 10000);
    const retailPrice = normalizeVndPrice(currentRetailPrices[quote.fuel_type], 19845);
    const netCostPerLiter = retailPrice - Number(quote.discount_per_liter) + Number(quote.freight_per_liter);
    const totalLandedAmount = vol * netCostPerLiter;

    const newBatch = {
      id: Date.now(),
      batch_code: `LO-2611-0${inventoryBatches.length + 1}`,
      station_id: stObj.id,
      station_code: stObj.station_code,
      supplier_name: quote.supplier_name,
      fuel_type: quote.fuel_type,
      volume_liters: vol,
      retail_price_at_import: retailPrice,
      discount_per_liter: Number(quote.discount_per_liter),
      freight_per_liter: Number(quote.freight_per_liter),
      net_cost_per_liter: netCostPerLiter,
      total_cost_amount: totalLandedAmount,
      import_date: getTodayVN(),
    };
    setInventoryBatches((prev) => [newBatch, ...prev]);
    return { newBatch };
  };

  // createTask & updateTaskReport được ủy quyền qua createAdminComplianceActions (adminComplianceService.js)

  const createPriceUpdate = async (payload) => {
    const cleanRon95 = normalizeVndPrice(payload.RON95_III, 19845);
    const cleanE5 = normalizeVndPrice(payload.E5_RON92, 19399);
    const cleanDo = normalizeVndPrice(payload.DO_005S, 26822);
    const newUpdate = {
      id: Date.now(),
      update_code: `GIA-${getTodayVN().replace(/-/g, '')}-0${priceUpdates.length + 1}`,
      title: payload.title,
      effective_time: payload.effective_time,
      created_by_name: userProfile?.full_name,
      fuel_prices: { RON95_III: cleanRon95, E5_RON92: cleanE5, DO_005S: cleanDo },
      confirmations: stations.map((st) => ({ station_id: st.id, station_code: st.station_code, station_name: st.station_name, is_confirmed: false, confirmed_by_name: null, confirmed_at: null })),
    };
    setPriceUpdates((prev) => [newUpdate, ...prev]);

    logAuditEvent({
      action: 'CHANGE_PRICE_ORDER',
      action_name: 'Phát hành lệnh điều hành giá bán lẻ',
      module: 'PriceUpdates',
      module_name: 'Điều hành Giá & Trụ Bơm',
      target_id: newUpdate.update_code,
      target_name: newUpdate.title,
      old_value: currentRetailPrices,
      new_value: {
        RON95_III: cleanRon95,
        E5_RON92: cleanE5,
        DO_005S: cleanDo,
        effective_time: newUpdate.effective_time,
      },
      note: `Lệnh giá hiệu lực từ ${newUpdate.effective_time} do ${userProfile?.full_name} ban hành`,
    });

    return newUpdate;
  };

  const confirmStationPrice = async (updateId, stationId) => {
    const nowStr = new Date().toLocaleString('vi-VN');
    setPriceUpdates((prev) =>
      prev.map((upd) =>
        upd.id === updateId
          ? {
              ...upd,
              confirmations: upd.confirmations.map((c) =>
                c.station_id === stationId ? { ...c, is_confirmed: true, confirmed_by_name: userProfile?.full_name, confirmed_at: nowStr } : c
              ),
            }
          : upd
      )
    );
  };

  // Ban hành Quyết định Điều chỉnh Giá bán lẻ (Chỉ DIRECTOR và ACCOUNTANT)
  const publishPriceAdjustment = async (adjustmentData, currentUser = userProfile, options = {}) => {
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(currentUser?.role_code)) {
      return { success: false, message: 'Chỉ Giám Đốc hoặc Kế Toán Trưởng mới có quyền ban hành Quyết định điều chỉnh giá!' };
    }

    if (isSupabaseMode()) {
      try {
        const res = await publishPriceAdjustmentRemote({
          adjustmentData,
          noticeFile: options?.noticeFile || adjustmentData?.noticeFile || null,
          companyId: currentUser?.company_id || userProfile?.company_id,
        });
        const latestList = await refreshPriceAdjustments(currentUser?.company_id || userProfile?.company_id);
        const publishedAdj = latestList.find((p) => p.id === res.adjustmentId || p.decision_no === res.decisionNo) || null;
        return {
          success: true,
          decisionNo: res.decisionNo,
          adjustmentId: res.adjustmentId,
          adjustment: publishedAdj,
          idempotent: res.idempotent,
        };
      } catch (err) {
        return { success: false, message: err?.message || 'Không thể ban hành Quyết định điều chỉnh giá trên Supabase.' };
      }
    }

    const publishedAdjustment = buildLocalPriceAdjustmentRecord({
      adjustmentData,
      currentUser,
      existingAdjustments: priceAdjustments,
      stations,
      fallbackStations: INITIAL_STATIONS,
    });
    setPriceAdjustments((prev) => [publishedAdjustment, ...(Array.isArray(prev) ? prev.filter((p) => p.id !== publishedAdjustment.id) : [])]);
    setVoucherVault((prev) => [buildPriceDecisionVoucherSnapshot(publishedAdjustment, systemConfig), ...(Array.isArray(prev) ? prev : [])]);
    logAuditEvent({
      action: 'PUBLISH_PRICE_DECISION',
      action_name: 'Ban hành Quyết định Điều chỉnh Giá',
      module: 'PriceUpdates',
      module_name: 'Điều hành Giá 15h Thứ Năm',
      target_id: publishedAdjustment.decision_no,
      target_name: `Công văn ${publishedAdjustment.bct_dispatch_no}`,
      old_value: currentRetailPrices,
      new_value: publishedAdjustment.items,
      note: `Ban hành bởi ${publishedAdjustment.published_by} hiệu lực ${publishedAdjustment.effective_time} ngày ${publishedAdjustment.effective_date}`,
    });
    return { success: true, decisionNo: publishedAdjustment.decision_no, adjustment: publishedAdjustment };
  };

  // Xác nhận đổi giá trụ bơm (STATION_MGR / DIRECTOR / ACCOUNTANT)
  const acknowledgePriceChange = async (adjustmentId, stationId, currentUser = userProfile, pumpPhotoOrFile = null) => {
    if (isSupabaseMode()) {
      try {
        const pumpPhotoFile = typeof Blob !== 'undefined' && pumpPhotoOrFile instanceof Blob ? pumpPhotoOrFile : null;
        const res = await acknowledgePriceAdjustmentRemote({
          adjustmentId,
          stationId,
          pumpPhotoFile,
          companyId: currentUser?.company_id || userProfile?.company_id,
        });
        await refreshPriceAdjustments(currentUser?.company_id || userProfile?.company_id);
        return { success: true, stationName: res.stationName, acknowledgedAt: res.acknowledgedAt, pumpPhotoPath: res.pumpPhotoPath };
      } catch (err) {
        return { success: false, message: err?.message || 'Không thể xác nhận đổi giá trụ bơm trên Supabase.' };
      }
    }

    const { nextList, updatedDecisionNo, updatedStationName } = applyLocalPriceAcknowledge(priceAdjustments, {
      adjustmentId,
      stationId,
      currentUser,
      pumpPhotoUrl: pumpPhotoOrFile,
    });
    setPriceAdjustments(nextList);
    logAuditEvent({
      action: 'ACKNOWLEDGE_PRICE_CHANGE',
      action_name: 'Xác nhận đổi giá trụ bơm',
      module: 'PriceUpdates',
      module_name: 'Điều hành Giá 15h Thứ Năm',
      target_id: updatedDecisionNo || String(adjustmentId),
      target_name: updatedStationName || 'Trạm Xăng Dầu',
      note: `CHT ${currentUser?.full_name || ''} xác nhận: Đã chốt chỉ số trước 15h00 & cài xong đơn giá mới trên trụ bơm EGAS`,
    });
    return { success: true, stationName: updatedStationName };
  };

  // Thu hồi (VOIDED) kỳ điều hành giá (Chỉ DIRECTOR và ACCOUNTANT)
  const voidPriceAdjustment = async (adjustmentId, reason, currentUser = userProfile) => {
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(currentUser?.role_code)) {
      return { success: false, message: 'Chỉ Giám Đốc hoặc Kế Toán Trưởng mới có quyền thu hồi kỳ điều hành giá!' };
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      return { success: false, message: 'Vui lòng nhập lý do thu hồi kỳ điều hành giá.' };
    }

    if (isSupabaseMode()) {
      try {
        const res = await voidPriceAdjustmentRemote({ adjustmentId, reason: cleanReason });
        await refreshPriceAdjustments(currentUser?.company_id || userProfile?.company_id);
        return { success: true, decisionNo: res.decisionNo, status: res.status, voidReason: res.voidReason };
      } catch (err) {
        return { success: false, message: err?.message || 'Không thể thu hồi kỳ điều hành giá trên Supabase.' };
      }
    }

    const { nextList, voidedDecisionNo } = applyLocalPriceVoid(priceAdjustments, {
      adjustmentId,
      reason: cleanReason,
      currentUser,
    });
    setPriceAdjustments(nextList);
    logAuditEvent({
      action: 'VOID_PRICE_DECISION',
      action_name: 'Thu hồi Quyết định Điều chỉnh Giá',
      module: 'PriceUpdates',
      module_name: 'Điều hành Giá 15h Thứ Năm',
      target_id: voidedDecisionNo || String(adjustmentId),
      target_name: voidedDecisionNo || String(adjustmentId),
      note: `Thu hồi bởi ${currentUser?.full_name || ''} — Lý do: ${cleanReason}`,
    });
    return { success: true, decisionNo: voidedDecisionNo, status: 'VOIDED', voidReason: cleanReason };
  };

  // addStaffMember, updateStaffMember, toggleStaffActive, resetStaffPassword được ủy quyền qua createHrPayrollActions (hrPayrollService.js)

  const {
    addStation,
    updateStation,
    toggleStationActive,
    quickCreatePartner,
    saveBccContractWithTiers,
    toggleBccContractActive,
    saveTank,
    toggleTankActive,
    saveBaremPoint,
    deleteBaremPoint,
    savePumpNozzle,
    togglePumpNozzleActive,
  } = useMemo(
    () =>
      createStationInfrastructureActions({
        companyId: userProfile?.company_id,
        stations,
        stationHighWaterMark,
        setStations,
        setStationHighWaterMark,
        setBccContracts,
        setTankBaremTables,
        setPumpNozzles,
        setPartners,
        refreshStationInfrastructure,
        logAuditEvent,
      }),
    [userProfile?.company_id, stations, stationHighWaterMark, setStationHighWaterMark, setPartners, refreshStationInfrastructure, logAuditEvent]
  );

  // Nối mỏng 10 handlers vận hành Đợt 3A từ stationCashRequestService (tránh phình DataContext)
  const stationOpsStateRef = useRef({});
  stationOpsStateRef.current = {
    userProfile,
    stations,
    initialStations: INITIAL_STATIONS,
    currentRetailPrices,
    openingBalances,
    tankBaremTables,
    tankDeliveries,
    shiftLogs,
    requests,
    cashDeposits,
  };

  const {
    createShiftLog,
    updateShiftLog: editShiftLog,
    deleteShiftLog,
    confirmShiftBankDeposit,
    submitCashDeposit,
    confirmCashDeposit,
    createTankLog,
    addTankDelivery,
    createTankerReceipt,
    createRequest,
    actOnRequest,
    recordCashCount,
  } = useMemo(
    () =>
      createStationOperationsActions({
        getContextState: () => stationOpsStateRef.current,
        refreshStationOperations,
        refreshStationInfrastructure,
        logAuditEvent,
        generateVoucherNo,
        numberToVietnameseWords,
        uploadFieldEvidenceImage,
        setShiftLogs,
        setTankLogs,
        setTankDeliveries,
        setTankerReceipts,
        setRequests,
        setCashDeposits,
        setCashCountLogs,
        setManualJournalEntries,
        setVoucherVault,
      }),
    [
      refreshStationOperations,
      refreshStationInfrastructure,
      logAuditEvent,
      generateVoucherNo,
      setShiftLogs,
      setTankLogs,
      setTankDeliveries,
      setTankerReceipts,
      setRequests,
      setCashDeposits,
      setCashCountLogs,
      setManualJournalEntries,
      setVoucherVault,
    ]
  );
  addTankDeliveryRef.current = addTankDelivery;

  // =========================================================================
  // HỢP NHẤT DÒNG TIỀN THỰC (CASHFLOW BRIDGE) - TK 111, 112
  // =========================================================================
  const unifiedCashflow = useMemo(() => {
    const safeOpeningBalances = Array.isArray(openingBalances?.accounts)
      ? openingBalances.accounts
      : Array.isArray(openingBalances)
      ? openingBalances
      : [];
    const safeShifts = Array.isArray(shiftLogs) ? shiftLogs : [];
    const safeCreditTxs = Array.isArray(creditTransactions) ? creditTransactions : [];
    const safeRequests = Array.isArray(requests) ? requests : [];
    const safeLoans = Array.isArray(bankLoans) ? bankLoans : [];

    // 1. Số dư đầu kỳ (Opening Balances)
    const opening111 = safeOpeningBalances
      .filter((o) => o?.accountCode && String(o.accountCode).startsWith('111'))
      .reduce((s, o) => s + (Number(o.debitOpening || 0) - Number(o.creditOpening || 0)), 0);

    const opening112 = safeOpeningBalances
      .filter((o) => o?.accountCode && String(o.accountCode).startsWith('112'))
      .reduce((s, o) => s + (Number(o.debitOpening || 0) - Number(o.creditOpening || 0)), 0);

    const opening113 = safeOpeningBalances
      .filter((o) => o?.accountCode && String(o.accountCode).startsWith('113'))
      .reduce((s, o) => s + (Number(o.debitOpening || 0) - Number(o.creditOpening || 0)), 0);

    const rawTxs = [];

    // Nguồn 1: Bán hàng M16 (shiftLogs)
    safeShifts.forEach((s) => {
      if (!s) return;
      const shiftDate = s.shift_date || '2026-11-12';
      const stationCode = s.station_code || 'HSP';
      const stationName = s.station_name || stationCode;

      // Doanh thu tính toán nếu chưa có egas_revenue
      let egasRevenue = Number(s.egas_revenue || 0);
      if (egasRevenue === 0 && Array.isArray(s.nozzle_readings)) {
        egasRevenue = s.nozzle_readings.reduce(
          (sum, n) =>
            sum +
            Math.max(
              0,
              (Number(n?.elec_close || 0) - Number(n?.elec_open || 0)) * Number(n?.unit_price || 0)
            ),
          0
        );
      }
      const creditSales = Number(s.credit_sales_amount || 0);
      const posTransfer = Number(s.customer_bank_transfer || 0);
      const cashSales = Math.max(0, Math.round(egasRevenue - creditSales - posTransfer));
      const expAmount = Number(s.shift_expense_amount || 0) + Number(s.pump_calibration_amount || 0);
      const bankDep = Number(s.bank_deposited || 0);

      // 1.1 Tiền mặt thu ca (Vào 111)
      if (cashSales > 0) {
        rawTxs.push({
          id: `cf-sh-${s.id}-cash`,
          date: shiftDate,
          voucher_no: `M16-${stationCode}-${s.id}`,
          station_code: stationCode,
          source_module: 'SHIFT_M16',
          source_label: 'Bán hàng M16',
          account_code: '1111',
          account_label: '111 - Tiền mặt / Két sắt',
          inflow: cashSales,
          outflow: 0,
          description: `Thu tiền mặt bán lẻ ca ${s.shift_type || ''} - ${stationName}`,
        });
      }

      // 1.2 Tiền chuyển khoản POS/QR (Vào 112)
      if (posTransfer > 0) {
        rawTxs.push({
          id: `cf-sh-${s.id}-pos`,
          date: shiftDate,
          voucher_no: `POS-${stationCode}-${s.id}`,
          station_code: stationCode,
          source_module: 'SHIFT_M16',
          source_label: 'Bán hàng M16',
          account_code: '1121',
          account_label: '112 - Tiền gửi Ngân hàng',
          inflow: posTransfer,
          outflow: 0,
          description: `Doanh thu POS/QR chuyển khoản vào TK Công ty - ${stationName}`,
        });
      }

      // 1.3 Chi tiền mặt tại ca (Ra 111)
      if (expAmount > 0) {
        rawTxs.push({
          id: `cf-sh-${s.id}-exp`,
          date: shiftDate,
          voucher_no: `PC-TR-${stationCode}-${s.id}`,
          station_code: stationCode,
          source_module: 'SHIFT_M16',
          source_label: 'Bán hàng M16',
          account_code: '1111',
          account_label: '111 - Tiền mặt / Két sắt',
          inflow: 0,
          outflow: expAmount,
          description: `Chi vận hành ca & lường trụ tại trạm - ${stationName}`,
        });
      }

      // 1.4 Tiền trạm nộp về công ty (Khi kế toán xác nhận: Nợ 1121 hoặc 1111-VP / Có 1111-CHxx)
      if (bankDep > 0 && s.bank_deposit_status === 'CONFIRMED') {
        const isOffice = s.bank_deposit_destination === 'OFFICE_CASH';
        rawTxs.push({
          id: `cf-sh-${s.id}-dep-out`,
          date: shiftDate,
          voucher_no: isOffice ? `PC-NOP-${stationCode}-${s.id}` : `GNT-${stationCode}-${s.id}`,
          station_code: stationCode,
          source_module: 'SHIFT_M16',
          source_label: 'Bán hàng M16',
          account_code: `1111.${stationCode}`,
          account_label: '111 - Tiền mặt két trạm',
          inflow: 0,
          outflow: bankDep,
          description: isOffice
            ? `Trạm nộp tiền mặt về quỹ Văn phòng - ${stationName}`
            : `Trạm xuất nộp tiền mặt vào TK Ngân hàng - ${stationName}`,
        });

        rawTxs.push({
          id: `cf-sh-${s.id}-dep-in`,
          date: shiftDate,
          voucher_no: isOffice ? `PT-VP-${stationCode}-${s.id}` : `BC-NH-${stationCode}-${s.id}`,
          station_code: stationCode,
          source_module: 'SHIFT_M16',
          source_label: 'Bán hàng M16',
          account_code: isOffice ? '1111-VP' : '1121',
          account_label: isOffice ? '111 - Quỹ Văn phòng' : '112 - Tiền gửi Ngân hàng',
          inflow: bankDep,
          outflow: 0,
          description: isOffice
            ? `Thủ quỹ VP đã thu tiền nộp từ trạm - ${stationName}`
            : `Ngân hàng Báo Có tiền trạm nộp - ${stationName}`,
        });
      }
    });

    // Nguồn 2: Thu công nợ B2B (creditTransactions)
    safeCreditTxs.forEach((tx) => {
      if (!tx || tx.tx_type !== 'PAYMENT') return;
      const amt = Number(tx.amount || 0);
      if (amt <= 0) return;

      const isBank =
        tx.station_code === 'Văn Phòng' ||
        String(tx.voucher_code || '').toUpperCase().includes('UNC') ||
        String(tx.voucher_code || '').toUpperCase().includes('NH') ||
        String(tx.note || '').toLowerCase().includes('chuyển khoản') ||
        String(tx.note || '').toLowerCase().includes('ck');

      rawTxs.push({
        id: `cf-cr-${tx.id}`,
        date: tx.tx_date || '2026-11-12',
        voucher_no: tx.voucher_code || (isBank ? `UNC-B2B-${tx.id}` : `PT-B2B-${tx.id}`),
        station_code: tx.station_code || 'VP',
        source_module: 'CREDIT_B2B',
        source_label: 'Thu nợ B2B',
        account_code: isBank ? '1121' : '1111',
        account_label: isBank ? '112 - Tiền gửi Ngân hàng' : '111 - Tiền mặt / Két sắt',
        inflow: amt,
        outflow: 0,
        description: `Thu nợ B2B (${isBank ? 'Chuyển khoản NH' : 'Tiền mặt tại trạm'}): ${tx.company_name || tx.customer_code} - ${tx.note || ''}`,
      });
    });

    // Nguồn 3: Đề nghị duyệt chi (requests)
    safeRequests.forEach((req) => {
      if (!req || (req.status !== 'APPROVED' && req.status !== 'PAID')) return;
      const amt = Number(req.amount || 0);
      if (amt <= 0) return;

      const isBank =
        String(req.request_code || '').toUpperCase().includes('UNC') ||
        String(req.beneficiary_info || '').toLowerCase().includes('stk') ||
        String(req.beneficiary_info || '').toLowerCase().includes('vcb') ||
        String(req.beneficiary_info || '').toLowerCase().includes('ngân hàng') ||
        req.payment_method === 'BANK';

      rawTxs.push({
        id: `cf-req-${req.id}`,
        date: req.created_at ? req.created_at.slice(0, 10) : '2026-11-12',
        voucher_no: req.request_code || (isBank ? `UNC-${req.id}` : `PC-${req.id}`),
        station_code: req.station_name || 'VP',
        source_module: 'EXPENSE_OP',
        source_label: 'Chi vận hành',
        account_code: isBank ? '1121' : '1111',
        account_label: isBank ? '112 - Tiền gửi Ngân hàng' : '111 - Tiền mặt / Két sắt',
        inflow: 0,
        outflow: amt,
        description: `Chi vận hành / Tạm ứng: ${req.title} (${req.beneficiary_info || req.requester_name || ''})`,
      });
    });

    // Nguồn 4: Vay ngân hàng (bankLoans)
    safeLoans.forEach((loan) => {
      if (!loan) return;
      const principal = Number(loan.principal_amount || 0);
      if (principal > 0) {
        rawTxs.push({
          id: `cf-loan-disb-${loan.id}`,
          date: loan.disbursement_date || '2026-11-18',
          voucher_no: loan.contract_no,
          station_code: loan.bank_name || 'NH',
          source_module: 'BANK_LOAN',
          source_label: 'Vay ngân hàng',
          account_code: '1121',
          account_label: '112 - Tiền gửi Ngân hàng',
          inflow: principal,
          outflow: 0,
          description: `Giải ngân KUNN: ${loan.contract_no} (${loan.bank_name}) - ${loan.purpose_note || 'Bổ sung vốn lưu động'}`,
        });
      }

      if (loan.status === 'PAID') {
        const settleAmt = Number(loan.settled_amount || loan.principal_amount || 0);
        rawTxs.push({
          id: `cf-loan-settle-${loan.id}`,
          date: loan.settled_date || loan.due_date || loan.disbursement_date || '2026-11-20',
          voucher_no: `UNC-TT-${loan.contract_no}`,
          station_code: loan.bank_name || 'NH',
          source_module: 'BANK_LOAN',
          source_label: 'Vay ngân hàng',
          account_code: '1121',
          account_label: '112 - Tiền gửi Ngân hàng',
          inflow: 0,
          outflow: settleAmt,
          description: `Tất toán khế ước vay KUNN: ${loan.contract_no} (${loan.bank_name})`,
        });
      }
    });

    // Sắp xếp theo ngày tăng dần để tính tồn lũy kế
    rawTxs.sort((a, b) => (a.date || '').localeCompare(b.date || '') || String(a.id).localeCompare(String(b.id)));

    let r111 = opening111;
    let r112 = opening112;
    let r113 = 0; // Đã loại bỏ hoàn toàn TK 113

    const computedTxs = rawTxs.map((t) => {
      const net = Number(t.inflow || 0) - Number(t.outflow || 0);
      if (t.account_code?.startsWith('111')) r111 += net;
      else if (t.account_code?.startsWith('112')) r112 += net;

      return {
        ...t,
        running111: r111,
        running112: r112,
        running113: 0,
        runningTotal: r111 + r112,
      };
    });

    const totalInflow = computedTxs.reduce((s, t) => s + Number(t.inflow || 0), 0);
    const totalOutflow = computedTxs.reduce((s, t) => s + Number(t.outflow || 0), 0);

    // Danh sách trả về xếp mới nhất lên đầu
    const sortedDescTxs = [...computedTxs].reverse();

    return {
      transactions: sortedDescTxs,
      opening111,
      opening112,
      opening113: 0,
      balance111: r111,
      balance112: r112,
      balance113: 0,
      totalAvailableCash: r111 + r112,
      totalCashFunds: r111 + r112,
      totalInflowInPeriod: totalInflow,
      totalOutflowInPeriod: totalOutflow,
      netCashflowInPeriod: totalInflow - totalOutflow,
    };
  }, [openingBalances, shiftLogs, creditTransactions, requests, bankLoans]);

  // Cập nhật ref cho factory createAccountingBccActions (luôn đọc state mới nhất, 0 TDZ)
  accountingBccCtxRef.current = {
    userProfile,
    stations,
    safeSystemConfig,
    INITIAL_SYSTEM_CONFIG,
    INITIAL_STATIONS,
    accountingLockDate,
    setAccountingLockDate,
    setSystemConfig,
    bankLoans,
    setBankLoans,
    fixedAssets,
    setFixedAssets,
    prepaidTools,
    setPrepaidTools,
    b09Notes,
    setB09Notes,
    bccContracts,
    bccSettlements,
    setBccSettlements,
    pumpNozzles,
    tankBaremTables,
    partners,
    shiftLogs,
    allJournalEntries,
    setManualJournalEntries,
    setVoucherVault,
    dailyReconciliations,
    setDailyReconciliations,
    purchaseInvoices,
    setPurchaseInvoices,
    salesInvoices,
    setSalesInvoices,
    creditCustomers,
    setRawCustomers,
    setCreditTransactions,
    currentRetailPrices,
    isPeriodLocked,
    generateVoucherNo,
    saveVoucherToVault,
    addManualJournalEntry,
    upsertPartnerByTaxCode,
    computeTransactionRecord,
    numberToVietnameseWords,
    logAuditEvent,
    refreshAccountingPeriod,
  };

  // Cập nhật ref cho factory createHrPayrollActions & createAdminComplianceActions (0 TDZ)
  hrPayrollCtxRef.current = {
    userProfile,
    stations,
    staffList,
    setStaffList,
    payrollRecords,
    setPayrollRecords,
    attendanceMatrices,
    setAttendanceMatrices,
    setManualJournalEntries,
    setMonthlyClosingSteps,
    setRequests,
    setSystemConfig,
    devSeeds,
    logAuditEvent,
    refreshAccountingPeriod,
    refreshAdminComplianceBundle,
  };

  adminComplianceCtxRef.current = {
    userProfile,
    stations,
    staffList,
    tasks,
    setTasks,
    tankLogs,
    allJournalEntries,
    systemConfig,
    safeSystemConfig,
    setSystemConfig,
    INITIAL_SYSTEM_CONFIG,
    INITIAL_ACCOUNTANT_VAULT,
    encryptedAccountantVault,
    setEncryptedAccountantVault,
    setComplianceDocs,
    setMaintenanceLogs,
    setSupplierDiscountLogs,
    setSupplierQuotes,
    setAuditLogs,
    setManualJournalEntries,
    setOfficeCostAllocationConfig,
  };

  return (
    <DataContext.Provider
      value={{
        adminComplianceHydrated,
        refreshAdminComplianceBundle,
        savePayrollBatch,
        uploadCompanyBrandingAsset,
        fetchAuditLogs,
        uploadVaultAttachment,
        DEFAULT_PAYROLL_POLICY_2026,
        calculateEmployeePayroll2026,
        calculateStationVolumeBonus,
        selectedAccountingMonth,
        setSelectedAccountingMonth,
        accountingHydrated,
        refreshAccountingPeriod,
        b09Notes,
        setB09Notes,
        saveB09Notes,
        bccSettlements,
        setBccSettlements,
        gdtInvoices,
        setGdtInvoices,
        postOperationalDocToLedger,
        stations,
        staffList,
        requests: visibleRequests,
        allRequests: requests,
        shiftLogs: visibleShiftLogs,
        creditCustomers: visibleCreditCustomers,
        creditTransactions,
        overLimitCount,
        tankLogs: visibleTankLogs,
        tankerReceipts: visibleTankerReceipts,
        internalSupplyLogs,
        lubeInventory,
        lossWarningStationsCount,
        lowTankAlerts,
        lowTankAlertCount,
        tasks: visibleTasks,
        priceUpdates,
        currentRetailPrices,
        supplierQuotes,
        priceForecasts,
        macroMarketData,
        inventoryBatches,
        openingBalances,
        allJournalEntries,
        advanceSettlements,
        supplierPayments,
        accountingLockDate,
        xmlInputInvoices,
        outputInvoices,
        matchedDebtVouchers,
        bankReconciledIds,
        fixedAssets,
        setFixedAssets,
        ccdcTools,
        prepaidTools,
        setPrepaidTools,
        setCcdcTools,
        tankBaremTables,
        setTankBaremTables,
        tanks: tankBaremTables,
        bccContracts,
        pumpNozzles,
        fuelCategories,
        chartOfAccounts,
        infraHydrated,
        refreshStationInfrastructure,
        payrollRecords,
        shareholderEquityLogs,
        voucherCounters,
        issuedVouchers,
        loadingData,
        actOnRequest,
        createRequest,
        markRequestPrinted,
        createShiftLog,
        editShiftLog,
        deleteShiftLog,
        confirmShiftBankDeposit,
        submitCashDeposit,
        confirmCashDeposit,
        recordCashCount,
        stationSafeCashSummary,
        opsHydrated,
        refreshStationOperations,
        loadMoreShifts,
        loadMoreTankOps,
        loadMoreCashAndRequests,
        createCreditCustomer,
        updateCreditCustomer,
        migrateAllPartnerCodesToTaxCode,
        deleteCreditCustomer,
        restoreCreditCustomer,
        recordCreditTransaction,
        checkCreditEligibility,
        importDailyExcelReport,
        toggleCustomerLock,
        createTankLog,
        createTankerReceipt,
        importLubeStock,
        addSupplierQuote,
        updatePriceForecast,
        updateMacroMopsConfig,
        updateMacroUsdRate,
        updateMacroE100Price,
        updatePlattsTableItem,
        applyTaxPolicyPreset,
        rolloverToNewThursdayCycle,
        syncMacroToPricingAnalytics,
        confirmTankerPurchaseOrder,
        createTask,
        updateTaskReport,
        createPriceUpdate,
        confirmStationPrice,
        priceAdjustments,
        setPriceAdjustments,
        priceAdjustmentsLoading,
        pendingPriceAdjustment,
        refreshPriceAdjustments,
        publishPriceAdjustment,
        acknowledgePriceChange,
        voidPriceAdjustment,
        getStationRetailPrice,
        getStationRetailPrices,
        getRetailPriceAt,
        INITIAL_PRICE_ADJUSTMENTS: devSeeds?.INITIAL_PRICE_ADJUSTMENTS || [],
        addStaffMember,
        updateStaffMember,
        toggleStaffActive,
        resetStaffPassword,
        addStation,
        updateStation,
        toggleStationActive,
        quickCreatePartner,
        saveBccContractWithTiers,
        toggleBccContractActive,
        saveTank,
        toggleTankActive,
        saveBaremPoint,
        deleteBaremPoint,
        savePumpNozzle,
        togglePumpNozzleActive,
        updateOpeningBalance,
        setOpeningBalances,
        updateOpeningBalancesPayload,
        cashDeposits,
        setCashDeposits,
        cashCountLogs,
        setCashCountLogs,
        createCashOrBankVoucher,
        markRequestDisbursed,
        voucherVault,
        setVoucherVault,
        generateVoucherNo,
        saveVoucherToVault,
        renumberVouchersInMonth,
        calculateAndPostMonthlyCOGS,
        getMonthlyCOGSPreview,
        runPeriodClosing,
        cancelPeriodClosing,
        monthlyClosingSteps,
        setMonthlyClosingSteps,
        getMonthlyClosingStatus,
        runMonthlyClosingStep,
        cancelMonthlyClosingStep,
        adjustOrReverseJournalEntry,
        updateManualJournalEntry,
        deleteManualJournalEntry,
        purchaseInvoices,
        setPurchaseInvoices,
        addPurchaseInvoice,
        updatePurchaseInvoice,
        deletePurchaseInvoice,
        postPurchaseInvoiceToLedger,
        unlockPurchaseInvoice,
        numberToVietnameseWords,
        addManualJournalEntry,
        addManualVoucherBatch,
        addShareholderEquityLog,
        createAdvanceSettlement,
        recordSupplierPayment,
        runPeriodEndClosing,
        setAccountingLockDate,
        addXmlInputInvoice,
        addOutputInvoice,
        toggleMatchDebtVoucher,
        toggleBankReconcile,
        importBankStatementBatch,
        runWeightedAverageCogsAdjustment,
        addFixedAsset,
        updateFixedAsset,
        disposeFixedAsset,
        transferAssetStation,
        addCcdcTool,
        addPrepaidTool,
        updatePrepaidTool,
        disposePrepaidTool,
        runMonthlyDepreciationAndAllocation,
        addBaremCalibrationPoint,
        updatePayrollEmployee,
        attendanceMatrices,
        setAttendanceMatrices,
        calculateEmployeeAttendanceSummary,
        updateAttendanceCell,
        batchUpdateAttendance,
        lockAttendanceMonth,
        unlockAttendanceMonth,
        runPayrollAccountingAndPayment,
        loadSamplePayrollPack,
        issueSequentialVoucher,
        clearAllDemoData,
        restoreDemoData,
        setShiftLogs,
        complianceDocs,
        setComplianceDocs,
        maintenanceLogs,
        setMaintenanceLogs,
        addComplianceDoc,
        updateComplianceDoc,
        deleteComplianceDoc,
        addMaintenanceLog,
        deleteMaintenanceLog,
        calculateDocDaysLeft,
        COMPLIANCE_DOC_TYPES,
        bankLoans,
        setBankLoans,
        addBankLoan,
        updateBankLoan,
        deleteBankLoan,
        settleBankLoan,
        calculateLoanDaysLeft,
        calculateLoanInterest,
        BANK_FACILITIES,
        auditLogs,
        setAuditLogs,
        logAuditEvent,
        officeCostAllocationConfig,
        setOfficeCostAllocationConfig,
        runOfficeCostAllocation,
        cancelManualJournalEntry,
        reverseManualJournalEntry,
        updateShiftLog,
        updateAccountingLockDate,
        unlockDocument,
        lockDocument,
        getDocStatus,
        itemsCatalog,
        setItemsCatalog,
        addItemCatalog,
        updateItemCatalog,
        toggleItemCatalogStatus,
        INITIAL_ITEMS_CATALOG,
        tankDeliveries,
        setTankDeliveries,
        addTankDelivery,
        getTankBookBalance,
        INITIAL_TANK_DELIVERIES: devSeeds?.INITIAL_TANK_DELIVERIES || [],
        dailyReconciliations,
        setDailyReconciliations,
        saveDailyReconciliation,
        postDailyReconciliation,
        unlockDailyReconciliation,
        INITIAL_DAILY_RECONCILIATIONS: devSeeds?.INITIAL_DAILY_RECONCILIATIONS || [],
        salesInvoices,
        setSalesInvoices,
        saveSalesInvoices,
        postSalesInvoicesToLedger,
        getFuelSalesInvoicesForReconcile,
        INITIAL_SALES_INVOICES: devSeeds?.INITIAL_SALES_INVOICES || [],
        unifiedCashflow,
        syncMode,
        setSyncMode,
        lastSyncedAt,
        isSyncing,
        refreshSyncData,
        isSupabaseConfigured,
        compressFieldImage,
        uploadFieldEvidenceImage,
        systemConfig: safeSystemConfig,
        setSystemConfig,
        updateSystemConfig,
        isPeriodLocked,
        INITIAL_SYSTEM_CONFIG,
        encryptedAccountantVault,
        saveEncryptedVault,
        resetAccountantVault,
        logVaultAudit,
        INITIAL_ACCOUNTANT_VAULT,
        supplierDiscountLogs,
        setSupplierDiscountLogs,
        addSupplierDiscountLog,
        marketIntelCache,
        setMarketIntelCache,
        isMarketSnapshotsHydrated,
        refreshMarketSnapshots,
        hydrateMarketIntelSnapshot,
        fetchMarketIntelRealtime,
        fetchSharedMarketSnapshot,
        saveWhatIfDeltaP,
        setMarketFreightMode,
        updateDepotFreight,
        INITIAL_DEPOT_FREIGHT_MATRIX,
        INITIAL_SUPPLIER_DISCOUNT_LOGS: devSeeds?.INITIAL_SUPPLIER_DISCOUNT_LOGS || [],
        INITIAL_MARKET_INTEL_CACHE: devSeeds?.INITIAL_MARKET_INTEL_CACHE || EMPTY_MARKET_CACHE,
        gcsBulletins,
        setGcsBulletins,
        latestGcsBulletin: Array.isArray(gcsBulletins) && gcsBulletins.length > 0 ? gcsBulletins[0] : (devSeeds?.INITIAL_GCS_BULLETINS?.[0] || null),
        addGcsBulletin,
        updateLatestGcsBulletin,
        gcsMarketState,
        hydrateGcsMarketSnapshot,
        saveGcsMarketState,
        INITIAL_GCS_BULLETINS: devSeeds?.INITIAL_GCS_BULLETINS || [],
        getStationSafeCash,
        importFuelPurchaseXml,
        deleteOrUnlockFuelPurchaseXml,
        settleAdvanceRequest,
        reconcileBankBatch,
        getAllowedStations,
        filterByStationScope,
        calculateBCCStationSettlement,
        postBCCStationSettlement,
        payoutBCCPartner,
        calculateB2BVolumeDiscounts,
        postB2BVolumeDiscount,
        rollbackB2BVolumeDiscount,
        rollbackAdvanceSettlement,
        wipeOperationalTransactions,
        loadStandardTestDataset,
        partners,
        setPartners,
        upsertPartnerByTaxCode,
        offsetPartnerDebt,
        cleanTaxCode,
        generateShortPartnerName,
        INITIAL_PARTNERS: devSeeds?.INITIAL_PARTNERS || [],
        importAncillaryGoods,
        recordAncillarySale,
        computeComplianceAndDebtAlerts,
        settle131KLRounding,
        accrueLoanInterest,
        carryOverYearEndPnL,
        getLocalStorageUsage,
        cleanupOldTestImages,
        safeSetItem,
        safeGetItem,
        computeB01BifurcatedBalances,
        computePartnerBalances,
        computeAccountBalance,
        settle3381Surplus,
        getCITCumulativeYTD,
        getTodayVN,
        getCurrentMonthVN,
        getNowTimestampVN,
        checkEntityUsage,
        upsertSmartImportJournalBatch,
      }}
    >
      {children}
    </DataContext.Provider>
  );
}

export const useData = () => useContext(DataContext);
export const useOptionalData = () => useContext(DataContext) ?? null;

