/**
 * HÀ SƠN PETRO - THỐNG NHẤT 1 CÔNG THỨC SẢN LƯỢNG NHIÊN LIỆU DUY NHẤT
 * Tuân thủ Thông tư 99/2025/TT-BTC, Nghị định 80/2023/NĐ-CP & Luật Kế toán 88/2015/QH13
 * 
 * Chuẩn hóa 3 phép tính dùng chung cho ShiftLogs, MobileShiftWizard, TankLoss,
 * LedgersAndTax (Đối chiếu 3 chiều) và GeneralAccounting (Giá vốn BQGQ):
 * 
 * 1. dispenser_liters = e_end - e_start (Lấy Đồng hồ Điện tử làm chuẩn doanh thu & đối chiếu HĐĐT)
 * 2. net_sold_liters = max(0, dispenser_liters - cpnb_liters - calibration_return_liters)
 *    (Tính Doanh thu vòi = net_sold_liters * locked_unit_price, đối chiếu M-Invoice, sản lượng tính Giá vốn)
 * 3. tank_deduct_liters = max(0, dispenser_liters - calibration_return_liters)
 *    (Trừ tồn sổ sách bồn: CPNB đã rút khỏi bồn nên vẫn trừ; Kiểm định đổ hoàn lại bồn nên KHÔNG trừ)
 */

export function calculateDispenserLiters(e_end = 0, e_start = 0) {
  const end = Number(e_end || 0);
  const start = Number(e_start || 0);
  return Math.max(0, end - start);
}

export function calculateNetSoldLiters(dispenser_liters = 0, cpnb_liters = 0, calibration_return_liters = 0) {
  const disp = Number(dispenser_liters || 0);
  const cpnb = Number(cpnb_liters || 0);
  const calib = Number(calibration_return_liters || 0);
  return Math.max(0, disp - cpnb - calib);
}

export function calculateTankDeductLiters(dispenser_liters = 0, calibration_return_liters = 0) {
  const disp = Number(dispenser_liters || 0);
  const calib = Number(calibration_return_liters || 0);
  return Math.max(0, disp - calib);
}

export function calculateMechanicalDifference(m_liters = 0, e_liters = 0) {
  const m = Number(m_liters || 0);
  const e = Number(e_liters || 0);
  const diff = m - e;
  const diffPct = e > 0 ? (diff / e) * 100 : 0;
  return {
    diff_liters: diff,
    diff_pct: Number(diffPct.toFixed(2)),
    is_suspicious: Math.abs(diffPct) > 1.5, // Chênh lệch cơ/điện > 1.5% -> Cảnh báo can thiệp vòi
  };
}

export function computeFuelVolumeMetrics(input = {}) {
  const e_start = Number(input.e_start ?? input.meter_start_electronic ?? 0);
  const e_end = Number(input.e_end ?? input.meter_end_electronic ?? 0);
  const m_start = Number(input.m_start ?? input.meter_start_mechanical ?? 0);
  const m_end = Number(input.m_end ?? input.meter_end_mechanical ?? 0);
  const cpnb_liters = Number(input.cpnb_liters ?? input.internal_fuel_liters ?? 0);
  const calibration_return_liters = Number(input.calibration_return_liters ?? input.test_pump_return_liters ?? 0);

  const dispenser_liters = calculateDispenserLiters(e_end, e_start);
  const mechanical_liters = calculateDispenserLiters(m_end, m_start);
  const net_sold_liters = calculateNetSoldLiters(dispenser_liters, cpnb_liters, calibration_return_liters);
  const tank_deduct_liters = calculateTankDeductLiters(dispenser_liters, calibration_return_liters);
  const meter_check = calculateMechanicalDifference(mechanical_liters, dispenser_liters);

  return {
    dispenser_liters,
    mechanical_liters,
    cpnb_liters,
    calibration_return_liters,
    net_sold_liters,
    tank_deduct_liters,
    meter_check,
  };
}
