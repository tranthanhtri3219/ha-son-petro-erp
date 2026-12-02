import React, { useState, useMemo } from 'react';
import { useData, normalizeVndPrice } from '../contexts/DataContext';
import { computeOrderTimingAnalysis } from '../utils/appSafetyGuards';
import {
  Badge,
  Button,
  DataTableShell,
  EmptyState,
  FieldInput,
} from '../components/ui/IndustrialUI';

const FUEL_TYPES = [
  { key: 'RON95_III', label: 'Xăng E10 RON 95-III' },
  { key: 'E5_RON92', label: 'Xăng E5 RON 92-II' },
  { key: 'DO_005S', label: 'Dầu Điêzen DO 0.05S-II' },
  { key: 'DO_0001S', label: 'Dầu Điêzen DO 0.001S-V (Mức 5)' },
];

export default function PricingAnalytics({ setActiveTab }) {
  const {
    stations = [],
    tankLogs = [],
    currentRetailPrices,
    supplierQuotes = [],
    supplierDiscountLogs = [],
    priceForecasts,
    addSupplierQuote,
    updatePriceForecast,
    confirmTankerPurchaseOrder,
  } = useData();

  const [selectedFuel, setSelectedFuel] = useState('RON95_III');
  const [orderStationId, setOrderStationId] = useState(() => stations?.[0]?.id || '');
  const [orderVolume, setOrderVolume] = useState(16000);
  const [postThursdayDiscount, setPostThursdayDiscount] = useState(650);
  const [showAddQuoteModal, setShowAddQuoteModal] = useState(false);
  const [orderSuccessMsg, setOrderSuccessMsg] = useState('');

  const [quoteForm, setQuoteForm] = useState({
    supplier_name: '',
    warehouse_name: 'Tổng kho Nhà Bè',
    fuel_type: 'RON95_III',
    discount_per_liter: 750,
    freight_per_liter: 140,
    payment_term: 'UNC trước khi xuất kho',
  });

  const formatVND = (num) =>
    new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));

  const mergedQuotes = useMemo(() => {
    const src = (supplierDiscountLogs && supplierDiscountLogs.length > 0) ? supplierDiscountLogs : supplierQuotes;
    return Array.isArray(src) ? src : [];
  }, [supplierDiscountLogs, supplierQuotes]);

  const activeQuotes = useMemo(() => {
    return mergedQuotes
      .filter((q) => {
        const code = String(q.fuel_type || q.item_code || '').toUpperCase().replace(/-/g, '_');
        const sel = String(selectedFuel || '').toUpperCase().replace(/-/g, '_');
        return code === sel || code.startsWith(sel.slice(0, 5));
      })
      .map((q) => {
        const disc = Number(q.discount_per_liter ?? q.discount_vnd_per_liter ?? 0);
        const fr = Number(q.freight_per_liter ?? q.transport_fee_vnd_per_liter ?? q.freight_fee ?? 0);
        return {
          ...q,
          warehouse_name: q.warehouse_name || q.depot_name || '',
          discount_per_liter: disc,
          freight_per_liter: fr,
          net_discount: disc - fr,
        };
      })
      .sort((a, b) => b.net_discount - a.net_discount);
  }, [mergedQuotes, selectedFuel]);

  const bestQuote = activeQuotes[0] || {
    supplier_name: 'Chưa có báo giá chiết khấu',
    warehouse_name: '—',
    discount_per_liter: 0,
    freight_per_liter: 0,
    net_discount: 0,
  };

  const currentForecast = priceForecasts[selectedFuel] || {
    singapore_platts_avg: 98.86,
    predicted_delta: -307,
    operating_cost_per_liter: 320,
    min_target_profit_per_liter: 150,
  };

  // Tổng sức chứa hầm trống thực tế từ Sổ Đo Hầm
  const emptyTankSpaceLiters = useMemo(() => {
    const cap = stations.reduce((s, st) => s + Number(st.capacity_liters || 0), 0);
    const stock = tankLogs.reduce((s, t) => s + Number(t.actual_closing_liters || 0), 0);
    return Math.max(10000, cap - stock);
  }, [stations, tankLogs]);

  // BÀI TOÁN SO SÁNH TIỀN MẶT: "NHẬP ĐẦY BỒN HÔM NAY" VS "CHỜ SAU 15H00 THỨ NĂM"
  const buyTimingComparison = useMemo(() => {
    return computeOrderTimingAnalysis({
      orderVolume,
      bestQuote,
      currentForecast,
      postThursdayDiscount,
    });
  }, [orderVolume, bestQuote, currentForecast, postThursdayDiscount]);

  const handleConfirmPurchase = async (quote) => {
    await confirmTankerPurchaseOrder({
      quote,
      station_id: orderStationId,
      volume_liters: orderVolume,
    });
    setOrderSuccessMsg(
      `Đã chốt nhập ${formatVND(orderVolume)} L ${selectedFuel} từ ${quote.supplier_name} về Trạm 0${orderStationId} và tạo lệnh chi #UNC.`
    );
    setTimeout(() => setOrderSuccessMsg(''), 6000);
  };

  const handleCreateQuote = async (e) => {
    e.preventDefault();
    await addSupplierQuote({ ...quoteForm, fuel_type: selectedFuel });
    setShowAddQuoteModal(false);
  };

  return (
    <div className="space-y-[20px]">
      {/* Header 1 dòng + Tối đa 1 nút chính */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="erp-page-title">Canh chiết khấu & Lợi nhuận</h1>
          <p className="text-[13px] leading-5 text-[var(--mute)]">
            So sánh biên chiết khấu ròng đầu mối và điểm thời gian đặt hàng trước/sau 15:00 Thứ Năm
          </p>
        </div>

        <Button
          variant="primary"
          size="md"
          icon="ph-plus"
          onClick={() => setShowAddQuoteModal(true)}
        >
          Nhập báo giá
        </Button>
      </div>

      {orderSuccessMsg && (
        <div className="px-3 py-2.5 rounded-[var(--radius-md)] bg-[var(--ok-soft)] border border-[var(--line)] text-[13px] font-medium text-[var(--ok)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-[16px] shrink-0" aria-hidden="true" />
            <span>{orderSuccessMsg}</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon="ph-arrow-right"
            onClick={() => setActiveTab && setActiveTab('requests')}
          >
            Xem lệnh chi #UNC
          </Button>
        </div>
      )}

      {/* Chọn mặt hàng */}
      <div className="flex flex-wrap gap-2">
        {FUEL_TYPES.map((f) => {
          const isActive = selectedFuel === f.key;
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => setSelectedFuel(f.key)}
              className={`h-[32px] px-3 rounded-[var(--radius-md)] text-[13px] font-semibold border cursor-pointer tabular-nums transition-colors ${
                isActive
                  ? 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]'
                  : 'bg-[var(--surface)] text-[var(--ink-2)] border-[var(--line)] hover:border-[var(--line-strong)]'
              }`}
            >
              {f.label} ({formatVND(normalizeVndPrice(currentRetailPrices[f.key], 19845))} ₫/L)
            </button>
          );
        })}
      </div>

      {/* BÀI TOÁN SO SÁNH TIỀN MẶT: NHẬP HÔM NAY VS CHỜ SAU 15H00 THỨ NĂM */}
      <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-[16px] space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 pb-3 border-b border-[var(--line)]">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="erp-card-title flex items-center gap-2">
              <i className="ph ph-scales text-[16px] text-[var(--teal)]" aria-hidden="true" />
              <span>So sánh nhập đầy bồn hôm nay và chờ sau 15:00 Thứ Năm</span>
            </h2>
            <Badge tone="neutral" variant="soft">
              Bồn trống: {formatVND(emptyTankSpaceLiters)} L
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="space-y-1">
              <label className="block erp-label">Sản lượng dự kiến nhập (L)</label>
              <input
                type="number"
                step="1000"
                value={orderVolume}
                onChange={(e) => setOrderVolume(e.target.value)}
                className="erp-input erp-mono w-32 text-right font-semibold tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label className="block erp-label">Dự báo tăng/giảm GBL T5 (đ/L)</label>
              <input
                type="number"
                value={currentForecast.predicted_delta}
                onChange={(e) =>
                  updatePriceForecast(selectedFuel, 'predicted_delta', e.target.value)
                }
                className="erp-input erp-mono w-28 text-right font-semibold text-[var(--teal)] tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label className="block erp-label">CK dự kiến sau T5 (đ/L)</label>
              <input
                type="number"
                step="50"
                value={postThursdayDiscount}
                onChange={(e) => setPostThursdayDiscount(e.target.value)}
                className="erp-input erp-mono w-28 text-right font-semibold tabular-nums"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[13px]">
          {/* Phương án 1 */}
          <div
            className={`p-4 rounded-[var(--radius-md)] border space-y-2 ${
              buyTimingComparison.shouldBuyNow
                ? 'bg-[var(--ok-soft)] border-[var(--ok)]'
                : 'bg-[var(--surface-muted)] border-[var(--line)]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--ink)]">
                Phương án 1: Nhập ngay hôm nay
              </span>
              {buyTimingComparison.shouldBuyNow && (
                <Badge tone="ok" variant="soft">
                  Tối ưu nhất
                </Badge>
              )}
            </div>
            <p className="text-[var(--ink-2)] text-[12px] leading-5">
              Lãi ròng chiết khấu hôm nay ({bestQuote.supplier_name}):{' '}
              <b className="tabular-nums">+{buyTimingComparison.todayNetMarginPerLiter} đ/L</b>
            </p>
            <p className="text-[var(--ink-2)] text-[12px] leading-5">
              Lời/Lỗ tồn kho khi Thứ Năm đổi giá:{' '}
              <b
                className={`tabular-nums ${
                  buyTimingComparison.expectedRetailDelta >= 0
                    ? 'text-[var(--ok)]'
                    : 'text-[var(--flame)]'
                }`}
              >
                {buyTimingComparison.expectedRetailDelta >= 0
                  ? `+${buyTimingComparison.expectedRetailDelta}`
                  : buyTimingComparison.expectedRetailDelta}{' '}
                đ/L
              </b>
            </p>
            <div className="pt-2 border-t border-[var(--line)] flex justify-between items-center">
              <span className="font-semibold text-[var(--ink-2)]">Tổng lãi gộp lô hàng:</span>
              <span
                className={`text-[15px] font-bold tabular-nums ${
                  !buyTimingComparison.hasVolume
                    ? 'text-[var(--mute)]'
                    : buyTimingComparison.option1TotalProfit >= 0
                    ? 'text-[var(--ok)]'
                    : 'text-[var(--flame)]'
                }`}
              >
                {!buyTimingComparison.hasVolume
                  ? 'Chưa có sản lượng'
                  : buyTimingComparison.option1TotalProfit >= 0
                  ? `+${formatVND(buyTimingComparison.option1TotalProfit)} ₫`
                  : `${formatVND(buyTimingComparison.option1TotalProfit)} ₫`}
              </span>
            </div>
          </div>

          {/* Phương án 2 */}
          <div
            className={`p-4 rounded-[var(--radius-md)] border space-y-2 ${
              buyTimingComparison.hasVolume && !buyTimingComparison.shouldBuyNow
                ? 'bg-[var(--ok-soft)] border-[var(--ok)]'
                : 'bg-[var(--surface-muted)] border-[var(--line)]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--ink)]">
                Phương án 2: Chờ sau 15:00 Thứ Năm
              </span>
              {buyTimingComparison.hasVolume && !buyTimingComparison.shouldBuyNow && (
                <Badge tone="ok" variant="soft">
                  Tối ưu nhất
                </Badge>
              )}
            </div>
            <p className="text-[var(--ink-2)] text-[12px] leading-5">
              Không chịu rủi ro giảm giá tồn kho trước 15:00 Thứ Năm: <b className="tabular-nums">0 đ/L</b>
            </p>
            <p className="text-[var(--ink-2)] text-[12px] leading-5">
              Lãi ròng chiết khấu sau điều chỉnh giá:{' '}
              <b className="tabular-nums">+{buyTimingComparison.postThuNetMarginPerLiter} đ/L</b>
            </p>
            <div className="pt-2 border-t border-[var(--line)] flex justify-between items-center">
              <span className="font-semibold text-[var(--ink-2)]">Tổng lãi gộp lô hàng:</span>
              <span className="text-[15px] font-bold tabular-nums text-[var(--teal)]">
                {!buyTimingComparison.hasVolume
                  ? 'Chưa có sản lượng'
                  : `+${formatVND(buyTimingComparison.option2TotalProfit)} ₫`}
              </span>
            </div>
          </div>

          {/* Khuyến nghị cho Ban Giám Đốc (thẻ phẳng viền --teal) */}
          <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--teal)] flex flex-col justify-between space-y-2">
            <div>
              <span className="erp-label block">
                Khuyến nghị cho Ban Giám Đốc
              </span>
              {!buyTimingComparison.hasVolume ? (
                <>
                  <p className="text-[15px] font-bold mt-1 text-[var(--flame)]">Chưa có sản lượng</p>
                  <p className="text-[12px] text-[var(--mute)] mt-1 leading-5">
                    Vui lòng nhập sản lượng dự kiến (&gt; 0 lít) để tính toán thời điểm nhập hàng tối ưu.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-[15px] font-bold mt-1 text-[var(--ink)] flex items-center gap-1.5">
                    <i
                      className={`ph ${
                        buyTimingComparison.shouldBuyNow
                          ? 'ph-check-circle text-[var(--ok)]'
                          : 'ph-clock text-[var(--fuel)]'
                      } text-[16px] shrink-0`}
                      aria-hidden="true"
                    />
                    <span>
                      {buyTimingComparison.shouldBuyNow
                        ? `Nên chốt nhập ngay (${formatVND(orderVolume)} L)`
                        : 'Nên chờ sau 15:00 Thứ Năm'}
                    </span>
                  </p>
                  <p className="text-[12px] text-[var(--ink-2)] mt-1 leading-5">
                    {buyTimingComparison.shouldBuyNow
                      ? `Nhập hôm nay giúp lợi nhuận cao hơn phương án chờ đợi là +${formatVND(
                          buyTimingComparison.profitAdvantage
                        )} ₫.`
                      : `Chờ sau 15:00 Thứ Năm giúp tránh lệch giảm giá và bảo toàn thêm +${formatVND(
                          Math.abs(buyTimingComparison.profitAdvantage)
                        )} ₫.`}
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bảng So Sánh Chiết Khấu Đầu Mối & Đặt Hàng Xe Bồn */}
      <DataTableShell>
        <div className="px-3 py-2.5 border-b border-[var(--line)] bg-[var(--surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="erp-card-title">
            Bảng so sánh chiết khấu đầu mối ({FUEL_TYPES.find((f) => f.key === selectedFuel)?.label})
          </h3>
          <div className="flex items-center gap-2 text-[13px]">
            <span className="text-[var(--mute)]">Trạm nhận xe bồn:</span>
            <select
              value={orderStationId}
              onChange={(e) => setOrderStationId(Number(e.target.value))}
              aria-label="Trạm nhận xe bồn"
              className="erp-input cursor-pointer"
            >
              {stations.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.station_code} - {st.station_name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <table className="erp-table">
          <thead>
            <tr>
              <th>Đầu mối / Kho lấy hàng</th>
              <th className="num">Chiết khấu (đ/L)</th>
              <th className="num">Cước xe bồn (đ/L)</th>
              <th className="num">Lãi ròng tại trạm</th>
              <th>Thanh toán</th>
              <th className="text-right">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {activeQuotes.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-0">
                  <EmptyState
                    message="Chưa có báo giá chiết khấu cho mặt hàng này."
                    actionHint="Nhấn Nhập báo giá để thêm đầu mối."
                    className="border-0 rounded-none"
                  />
                </td>
              </tr>
            ) : (
              activeQuotes.map((q) => {
                const netRatio = Math.max(0, Math.min(100, Math.round((Number(q.net_discount || 0) / 1000) * 100)));
                const barTone =
                  q.net_discount >= 600
                    ? 'bg-[var(--teal)]'
                    : q.net_discount >= 350
                    ? 'bg-[var(--fuel)]'
                    : 'bg-[var(--flame)]';
                return (
                  <tr key={q.id}>
                    <td>
                      <div className="font-semibold text-[var(--ink)]">{q.supplier_name}</div>
                      <div className="text-[11px] leading-4 text-[var(--mute)]">{q.warehouse_name}</div>
                    </td>
                    <td className="num font-semibold text-[var(--teal)]">
                      +{formatVND(q.discount_per_liter)} đ/L
                    </td>
                    <td className="num text-[var(--flame)]">
                      -{formatVND(q.freight_per_liter)} đ/L
                    </td>
                    <td className="num">
                      <div className="inline-flex flex-col items-end gap-1 min-w-[110px]">
                        <span className="font-semibold text-[var(--ok)]">
                          +{formatVND(q.net_discount)} đ/L
                        </span>
                        <div className="w-full h-[6px] bg-[var(--surface-muted)] rounded-[var(--radius-sm)] overflow-hidden border border-[var(--line)]">
                          <div className={`h-full ${barTone}`} style={{ width: `${netRatio}%` }} />
                        </div>
                      </div>
                    </td>
                    <td className="text-[var(--ink-2)]">{q.payment_term}</td>
                    <td className="text-right whitespace-nowrap">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handleConfirmPurchase(q)}
                      >
                        Chốt xe bồn ({formatVND(orderVolume)} L)
                      </Button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </DataTableShell>

      {/* Modal thêm báo giá đầu mối */}
      {showAddQuoteModal && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] max-w-md w-full overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Thêm báo giá chiết khấu đầu mối</h3>
              <button
                type="button"
                onClick={() => setShowAddQuoteModal(false)}
                aria-label="Đóng hộp thoại thêm báo giá"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px] leading-none" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleCreateQuote} className="p-4 space-y-3">
              <FieldInput
                label="Tên đầu mối *"
                required
                placeholder="VD: PVOIL Miền Nam, Petrolimex..."
                value={quoteForm.supplier_name}
                onChange={(e) =>
                  setQuoteForm({ ...quoteForm, supplier_name: e.target.value })
                }
              />
              <FieldInput
                label="Kho lấy hàng *"
                required
                placeholder="VD: Tổng kho Nhà Bè"
                value={quoteForm.warehouse_name}
                onChange={(e) =>
                  setQuoteForm({ ...quoteForm, warehouse_name: e.target.value })
                }
              />
              <div className="grid grid-cols-2 gap-3">
                <FieldInput
                  label="Chiết khấu (đ/L)"
                  type="number"
                  required
                  value={quoteForm.discount_per_liter}
                  onChange={(e) =>
                    setQuoteForm({
                      ...quoteForm,
                      discount_per_liter: Number(e.target.value),
                    })
                  }
                  inputClassName="erp-mono text-right font-semibold"
                />
                <FieldInput
                  label="Cước vận tải (đ/L)"
                  type="number"
                  required
                  value={quoteForm.freight_per_liter}
                  onChange={(e) =>
                    setQuoteForm({
                      ...quoteForm,
                      freight_per_liter: Number(e.target.value),
                    })
                  }
                  inputClassName="erp-mono text-right font-semibold"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button variant="secondary" size="lg" onClick={() => setShowAddQuoteModal(false)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold cursor-pointer inline-flex items-center justify-center"
                >
                  Lưu báo giá
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
