/**
 * deleteGuard.js - Bộ kiểm tra ràng buộc chứng từ & Khóa Soft-Delete danh mục
 * Ngăn chặn tuyệt đối việc xóa cứng các danh mục cốt lõi đã phát sinh chứng từ
 * Bảo vệ tính toàn vẹn của Sổ Cái, Sổ Chi Tiết và Báo Cáo Tài Chính TT99
 */

/**
 * Kiểm tra xem một thực thể danh mục đã từng phát sinh chứng từ trong hệ thống hay chưa
 * @param {string} entityType 'STATION' | 'TANK' | 'NOZZLE' | 'ITEM' | 'PARTNER' | 'WAREHOUSE' | 'BANK_ACCOUNT' | 'FIXED_ASSET'
 * @param {string|number} entityId ID, mã hoặc định danh của thực thể
 * @param {object} snapshot Bộ dữ liệu hiện tại từ DataContext
 * @returns {{ inUse: boolean, count: number, modules: string[], reason: string }}
 */
export function checkEntityUsage(entityType, entityId, snapshot = {}) {
  if (!entityId || !entityType) {
    return { inUse: false, count: 0, modules: [], reason: '' };
  }

  const idStr = String(entityId).trim();
  const idNum = Number(entityId);
  const foundModules = new Set();
  let totalCount = 0;

  const {
    shiftLogs = [],
    tankDeliveries = [],
    tankDips = [],
    tankLogs = [],
    pumpNozzles = [],
    bccContracts = [],
    salesInvoices = [],
    purchaseInvoices = [],
    allJournalEntries = [],
    voucherVault = [],
    allRequests = [],
    requests = [],
    creditTransactions = [],
    fixedAssets = [],
    prepaidTools = [],
    tankBaremTables = [],
    stations = [],
  } = snapshot;

  const allTankDips = [...(Array.isArray(tankDips) ? tankDips : []), ...(Array.isArray(tankLogs) ? tankLogs : [])];

  const reqList = (Array.isArray(allRequests) && allRequests.length > 0) ? allRequests : (Array.isArray(requests) ? requests : []);

  switch (entityType.toUpperCase()) {
    // =======================================================================
    // 1. CỬA HÀNG / TRẠM XĂNG DẦU (STATION)
    // =======================================================================
    case 'STATION': {
      // Tìm mã trạm tương ứng nếu truyền id
      const st = (Array.isArray(stations) ? stations : []).find(
        (s) => String(s.id) === idStr || s.code === idStr || s.station_code === idStr
      );
      const stCode = st?.code || st?.station_code || idStr;

      // Ca bán hàng
      const shiftCount = (Array.isArray(shiftLogs) ? shiftLogs : []).filter(
        (s) => String(s.station_id) === idStr || s.station_code === stCode
      ).length;
      if (shiftCount > 0) {
        foundModules.add(`Ca bán hàng (${shiftCount})`);
        totalCount += shiftCount;
      }

      // Đo bồn & Nhập bồn
      const dipCount = allTankDips.filter(
        (d) => String(d.station_id) === idStr || d.station_code === stCode
      ).length;
      if (dipCount > 0) {
        foundModules.add(`Kiểm kê bồn (${dipCount})`);
        totalCount += dipCount;
      }

      // Hợp đồng BCC gắn trạm
      const bccCount = (Array.isArray(bccContracts) ? bccContracts : []).filter(
        (c) => String(c.station_id) === idStr
      ).length;
      if (bccCount > 0) {
        foundModules.add(`Hợp đồng BCC (${bccCount})`);
        totalCount += bccCount;
      }

      // Vòi bơm thuộc trạm
      const nozzleCount = (Array.isArray(pumpNozzles) ? pumpNozzles : []).filter(
        (n) => String(n.station_id) === idStr
      ).length;
      if (nozzleCount > 0) {
        foundModules.add(`Vòi bơm đang cấu hình (${nozzleCount})`);
        totalCount += nozzleCount;
      }

      // Sổ cái kế toán
      const jeCount = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
        (je) => String(je.station_id) === idStr || je.station_code === stCode
      ).length;
      if (jeCount > 0) {
        foundModules.add(`Bút toán sổ cái (${jeCount})`);
        totalCount += jeCount;
      }

      // Đề nghị chi / Tạm ứng
      const reqCount = reqList.filter(
        (r) => String(r.station_id) === idStr || r.station_code === stCode
      ).length;
      if (reqCount > 0) {
        foundModules.add(`Đề nghị chi/Tạm ứng (${reqCount})`);
        totalCount += reqCount;
      }
      break;
    }

    // =======================================================================
    // 2. BỒN CHỨA (TANK)
    // =======================================================================
    case 'TANK': {
      // Đo que bồn (tankDips & tankLogs)
      const dipCount = allTankDips.filter(
        (d) => String(d.tank_id) === idStr || String(d.tankId) === idStr
      ).length;
      if (dipCount > 0) {
        foundModules.add(`Nhật ký đo bồn (${dipCount})`);
        totalCount += dipCount;
      }

      // Phiếu nhập hàng vào bồn
      const delivCount = (Array.isArray(tankDeliveries) ? tankDeliveries : []).filter(
        (dl) => String(dl.tank_id) === idStr || String(dl.tankId) === idStr
      ).length;
      if (delivCount > 0) {
        foundModules.add(`Phiếu nhập xăng bồn (${delivCount})`);
        totalCount += delivCount;
      }

      // Vòi bơm đang đấu nối vào bồn
      const linkedNozzleCount = (Array.isArray(pumpNozzles) ? pumpNozzles : []).filter(
        (nz) => String(nz.tank_id) === idStr
      ).length;
      if (linkedNozzleCount > 0) {
        foundModules.add(`Vòi bơm đấu nối (${linkedNozzleCount})`);
        totalCount += linkedNozzleCount;
      }

      // Ca bán hàng gắn với bồn (đọc chuẩn nozzle_readings + fallback meters cũ)
      const shiftTankCount = (Array.isArray(shiftLogs) ? shiftLogs : []).filter((s) => {
        const readings = Array.isArray(s.nozzle_readings) && s.nozzle_readings.length > 0
          ? s.nozzle_readings
          : (Array.isArray(s.meters) ? s.meters : []);
        return readings.some((m) => String(m.tank_id ?? '') === idStr);
      }).length;
      if (shiftTankCount > 0) {
        foundModules.add(`Số liệu ca bán hàng (${shiftTankCount})`);
        totalCount += shiftTankCount;
      }
      break;
    }

    // =======================================================================
    // 3. VÒI BƠM / TRỤ BƠM (NOZZLE)
    // =======================================================================
    case 'NOZZLE': {
      const shiftNozzleCount = (Array.isArray(shiftLogs) ? shiftLogs : []).filter((s) => {
        const readings = Array.isArray(s.nozzle_readings) && s.nozzle_readings.length > 0
          ? s.nozzle_readings
          : (Array.isArray(s.meters) ? s.meters : []);
        return readings.some(
          (m) =>
            String(m.nozzle_id ?? '') === idStr ||
            String(m.nozzle_code ?? '') === idStr ||
            String(m.pump_id ?? '') === idStr ||
            String(m.id ?? '') === idStr
        );
      }).length;
      if (shiftNozzleCount > 0) {
        foundModules.add(`Chỉ số công tơ ca (${shiftNozzleCount})`);
        totalCount += shiftNozzleCount;
      }
      break;
    }

    // =======================================================================
    // 4. MẶT HÀNG / NHIÊN LIỆU (ITEM)
    // =======================================================================
    case 'ITEM': {
      // Hóa đơn bán ra
      const sinvCount = (Array.isArray(salesInvoices) ? salesInvoices : []).filter(
        (inv) =>
          inv.item_code === idStr ||
          inv.fuel_type === idStr ||
          (Array.isArray(inv.items) && inv.items.some((i) => i.item_code === idStr || i.fuel_type === idStr))
      ).length;
      if (sinvCount > 0) {
        foundModules.add(`Hóa đơn bán hàng (${sinvCount})`);
        totalCount += sinvCount;
      }

      // Hóa đơn đầu vào
      const pinvCount = (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).filter(
        (inv) => inv.fuel_type === idStr || inv.item_code === idStr
      ).length;
      if (pinvCount > 0) {
        foundModules.add(`Hóa đơn mua vào (${pinvCount})`);
        totalCount += pinvCount;
      }

      // Sổ cái kế toán
      const jeCount = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
        (je) => je.fuel_type === idStr || (je.description || '').toUpperCase().includes(idStr.toUpperCase())
      ).length;
      if (jeCount > 0) {
        foundModules.add(`Bút toán sổ cái (${jeCount})`);
        totalCount += jeCount;
      }
      break;
    }

    // =======================================================================
    // 5. ĐỐI TÁC / KHÁCH HÀNG / NHÀ CUNG CẤP (PARTNER)
    // =======================================================================
    case 'PARTNER': {
      // Giao dịch công nợ B2B
      const txCount = (Array.isArray(creditTransactions) ? creditTransactions : []).filter(
        (tx) => String(tx.customer_id) === idStr || tx.customer_code === idStr || tx.partner_id === idStr
      ).length;
      if (txCount > 0) {
        foundModules.add(`Giao dịch công nợ (${txCount})`);
        totalCount += txCount;
      }

      // Hóa đơn bán ra
      const sinvCount = (Array.isArray(salesInvoices) ? salesInvoices : []).filter(
        (inv) => String(inv.customer_id) === idStr || inv.customer_code === idStr || inv.customer_tax_code === idStr
      ).length;
      if (sinvCount > 0) {
        foundModules.add(`Hóa đơn bán ra (${sinvCount})`);
        totalCount += sinvCount;
      }

      // Hóa đơn mua vào
      const pinvCount = (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).filter(
        (inv) => String(inv.supplier_id) === idStr || inv.seller_tax_code === idStr || inv.supplier_code === idStr
      ).length;
      if (pinvCount > 0) {
        foundModules.add(`Hóa đơn nhà cung cấp (${pinvCount})`);
        totalCount += pinvCount;
      }

      // Bút toán sổ cái
      const jeCount = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
        (je) => String(je.partner_id) === idStr || je.customer_id === idStr
      ).length;
      if (jeCount > 0) {
        foundModules.add(`Bút toán công nợ sổ cái (${jeCount})`);
        totalCount += jeCount;
      }
      break;
    }

    // =======================================================================
    // 6. TÀI KHOẢN NGÂN HÀNG (BANK_ACCOUNT)
    // =======================================================================
    case 'BANK_ACCOUNT': {
      const jeCount = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
        (je) =>
          String(je.debit_account).startsWith(idStr) ||
          String(je.credit_account).startsWith(idStr) ||
          (je.description || '').includes(idStr)
      ).length;
      if (jeCount > 0) {
        foundModules.add(`Giao dịch sổ phụ/Sổ cái 1121 (${jeCount})`);
        totalCount += jeCount;
      }

      const reqCount = reqList.filter(
        (r) => String(r.payment_account).startsWith(idStr) || String(r.source_bank).includes(idStr)
      ).length;
      if (reqCount > 0) {
        foundModules.add(`Lệnh chi ngân hàng (${reqCount})`);
        totalCount += reqCount;
      }
      break;
    }

    // =======================================================================
    // 7. TÀI SẢN CỐ ĐỊNH (FIXED_ASSET)
    // =======================================================================
    case 'FIXED_ASSET': {
      const jeCount = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
        (je) => (je.source_ref_id === idStr || (je.description || '').includes(idStr)) && (je.debit_account === '211' || je.credit_account === '214')
      ).length;
      if (jeCount > 0) {
        foundModules.add(`Trích khấu hao TSCĐ (${jeCount})`);
        totalCount += jeCount;
      }
      break;
    }

    default:
      break;
  }

  const inUse = totalCount > 0;
  const modules = Array.from(foundModules);
  const reason = inUse
    ? `Mục này đã phát sinh ${totalCount.toLocaleString('vi-VN')} chứng từ tại [${modules.join(', ')}] nên không thể xóa vĩnh viễn để bảo toàn sổ sách cũ.`
    : '';

  return {
    inUse,
    count: totalCount,
    modules,
    reason,
  };
}

export default {
  checkEntityUsage,
};
