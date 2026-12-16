import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { getTodayVN } from '../../utils/vnDate';
import CurrencyInput from '../CurrencyInput';
import { sameStationId } from '../../services/stationInfrastructureService';
import { isSupabaseMode } from '../../utils/dataMode';

export default function MobileCashDeposit({ isOpen = true, onClose, onDepositSuccess }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    getStationSafeCash,
    shiftLogs = [],
    submitCashDeposit,
    createRequest,
    compressFieldImage,
    systemConfig,
  } = useData();

  const [stationId, setStationId] = useState(() => {
    if (userProfile?.role_code === 'STATION_MGR' && userProfile?.station_id) {
      return userProfile.station_id;
    }
    return stations[0]?.id || '';
  });

  useEffect(() => {
    if (!stationId && stations.length > 0) {
      setStationId(userProfile?.station_id || stations[0].id);
    }
  }, [stationId, stations, userProfile?.station_id]);

  const [destination, setDestination] = useState('BANK'); // 'BANK' | 'OFFICE_CASH'
  const dynamicBankOptions = useMemo(() => {
    const configured = Array.isArray(systemConfig?.bankAccounts) ? systemConfig.bankAccounts : [];
    if (configured.length > 0) {
      return configured.map((b) => ({
        id: b.sub_account || b.account_code || '1121',
        label: b.short_name || b.bank_name || b.sub_account || '1121',
      }));
    }
    return [
      { id: '1121-SHB', label: 'Shinhan' },
      { id: '1121-ACB', label: 'ACB' },
      { id: '1121-MB', label: 'MB Bank' },
    ];
  }, [systemConfig?.bankAccounts]);
  const [targetBank, setTargetBank] = useState(() => dynamicBankOptions[0]?.id || '1121-SHB');
  const [amount, setAmount] = useState('');
  // Giữ File nén tạm trong RAM (upload erp-attachments/cash-deposits/ lúc Gửi) + preview tạm có revokeObjectURL
  const [pendingReceiptFile, setPendingReceiptFile] = useState(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState('');
  const [note, setNote] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successBanner, setSuccessBanner] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    return () => {
      if (receiptPreviewUrl) URL.revokeObjectURL(receiptPreviewUrl);
    };
  }, [receiptPreviewUrl]);

  // Lấy thông tin két tiền trạm (1111-CHxx) từ get_station_safe_cash_summary_rpc
  const stationCashInfo = useMemo(() => {
    return getStationSafeCash ? getStationSafeCash(stationId) : { safeCash: 0, safeLimit: 60000000, pendingDepositAmount: 0 };
  }, [getStationSafeCash, stationId]);

  const currentSafeCash = Number(stationCashInfo?.safeCash || 0);

  const formatVND = (num) => Number(num || 0).toLocaleString('vi-VN');

  // Chụp ảnh biên lai nộp tiền / giấy nộp tiền (nén trong RAM, KHÔNG gán blob: vào DB payload)
  const handlePhotoCapture = async (file) => {
    if (!file) return;
    try {
      let preparedFile = file;
      if (typeof compressFieldImage === 'function' && file.type?.startsWith('image/')) {
        const comp = await compressFieldImage(file, 1000, 0.7);
        if (comp && comp.size > 0) {
          preparedFile = new File([comp], file.name.replace(/\.[^.]+$/, '.webp'), {
            type: comp.type || 'image/webp',
          });
        }
      }
      const previewUrl = URL.createObjectURL(preparedFile);
      setPendingReceiptFile(preparedFile);
      setReceiptPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return previewUrl;
      });
    } catch (e) {
      console.warn('Lỗi nén ảnh biên lai nộp tiền:', e);
    }
  };

  // Nộp tiền: gọi submitCashDeposit -> submit_cash_deposit_rpc (PENDING_CONFIRM, KHÔNG sinh TK 113)
  const handleSubmitDeposit = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const depositAmt = Math.round(Number(amount || 0));

    if (depositAmt <= 0) {
      setErrorMessage('Vui lòng nhập số tiền nộp hợp lệ lớn hơn 0 ₫!');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage('');

    try {
      const targetStation = stations.find((s) => sameStationId(s.id, stationId)) || {
        id: stationId,
        station_code: userProfile?.station_code || '',
        station_name: userProfile?.station_name || 'Cửa hàng xăng dầu',
      };

      const todayStr = getTodayVN();
      const latestShift = shiftLogs.find(
        (s) => sameStationId(s.station_id, stationId) && s.shift_date === todayStr
      );

      await submitCashDeposit(
        {
          station_id: stationId,
          station_code: targetStation.station_code || '',
          shift_log_id: latestShift?.id || null,
          deposit_date: todayStr,
          amount: depositAmt,
          destination_type: destination,
          target_account_code: destination === 'OFFICE_CASH' ? '1111-VP' : targetBank,
          depositor_name: userProfile?.full_name || 'Cửa hàng trưởng',
          note:
            note ||
            `Báo nộp tiền qua Mobile Cash Deposit: ${formatVND(depositAmt)} ₫ vào ${
              destination === 'OFFICE_CASH' ? 'Quỹ VP (1111-VP)' : targetBank
            }`,
        },
        pendingReceiptFile
      );

      // Ở local mode vẫn giữ tùy chọn tạo request báo nộp nếu cần; Supabase mode quản lý trực tiếp qua cash_deposits
      if (!isSupabaseMode() && createRequest) {
        try {
          await createRequest({
            station_id: stationId,
            request_type: 'PAYMENT',
            prefix: '#NTK',
            title: `Báo nộp tiền két: ${targetStation.station_code} → ${destination === 'OFFICE_CASH' ? 'Quỹ VP' : targetBank} (${formatVND(depositAmt)} ₫)`,
            amount: depositAmt,
            reason: `Nộp tiền ca bán hàng về Công ty. Đích: ${destination === 'OFFICE_CASH' ? '1111-VP (Quỹ VP)' : targetBank}.`,
            beneficiary_info: destination === 'OFFICE_CASH' ? 'Thủ Quỹ Văn Phòng' : `Tài Khoản ${systemConfig?.companyLegal?.shortName || 'Công Ty'}`,
          });
        } catch (rErr) {
          console.warn('Lỗi tạo request nộp tiền:', rErr);
        }
      }

      setSuccessBanner(
        `✓ Đã báo nộp ${formatVND(depositAmt)} ₫ thành công! Đích: ${
          destination === 'OFFICE_CASH' ? 'Quỹ VP (1111-VP)' : targetBank
        }. Trạng thái: Chờ Kế toán xác nhận (PENDING_CONFIRM).`
      );

      setAmount('');
      setPendingReceiptFile(null);
      setReceiptPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return '';
      });
      setNote('');

      if (onDepositSuccess) {
        onDepositSuccess({ amount: depositAmt, destination });
      }
    } catch (err) {
      setErrorMessage(err?.message || 'Có lỗi xảy ra khi gửi báo nộp tiền.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 p-0 sm:p-4 animate-fadeIn">
      <div className="w-full max-w-lg bg-white rounded-t-3xl sm:rounded-[var(--radius-lg)] border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header Modal */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-[var(--surface-muted)] text-white shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-white/10 flex items-center justify-center">
              <i className="ph ph-paper-plane-tilt text-lg"></i>
            </div>
            <div>
              <h3 className="text-sm font-bold  tracking-tight">
                Nộp Tiền Ca 2 Chạm
              </h3>
              <span className="text-[11px] text-teal-100">
                Chuyển tiền két trạm về Công ty • Không sinh TK 113
              </span>
            </div>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-colors cursor-pointer"
            >
              <i className="ph ph-x text-base"></i>
            </button>
          )}
        </div>

        {/* Nội dung form cuộn được */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 text-xs">
          {/* Thông báo thành công */}
          {successBanner && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between">
              <div className="flex items-center gap-2">
                <i className="ph ph-check-circle text-emerald-600 text-lg shrink-0"></i>
                <span>{successBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setSuccessBanner('')}
                className="text-emerald-700 hover:text-emerald-900"
              >
                ✕
              </button>
            </div>
          )}

          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-900 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between">
              <div className="flex items-center gap-2">
                <i className="ph ph-warning-circle text-rose-600 text-lg shrink-0"></i>
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorMessage('')}
                className="text-rose-700 hover:text-rose-900"
              >
                ✕
              </button>
            </div>
          )}

          {/* Thẻ hiển thị tồn két trạm hiện tại (1111-CHxx) */}
          <div
            className={`p-3.5 rounded-[var(--radius-lg)] border flex items-center justify-between ${
              stationCashInfo?.isOverLimit
                ? 'bg-amber-50 border-amber-300 text-amber-950'
                : 'bg-teal-50/60 border-teal-200 text-teal-950'
            }`}
          >
            <div>
              <div className="flex items-center gap-1.5">
                <i className="ph ph-vault text-teal-700 text-base"></i>
                <span className="font-bold  tracking-tight text-[11px] text-slate-600">
                  Tồn két trạm hiện tại ({stationCashInfo?.stationCode || 'HSP-CH01'})
                </span>
              </div>
              <div className="text-xl font-black tabular-nums mt-0.5 text-slate-900">
                {formatVND(currentSafeCash)} ₫
              </div>
              <span className="text-[11px] text-slate-500 block">
                Định mức két: {formatVND(stationCashInfo?.safeLimit || 60000000)} ₫
              </span>
              {Number(stationCashInfo?.pendingDepositAmount || 0) > 0 && (
                <span className="text-[11px] text-amber-700 font-semibold block">
                  Đang chờ Kế toán xác nhận: {formatVND(stationCashInfo.pendingDepositAmount)} ₫
                </span>
              )}
            </div>

            {stationCashInfo?.isOverLimit && (
              <span className="px-2 py-1 rounded-lg bg-amber-200 text-amber-900 text-[11px] font-bold">
                Vượt định mức!
              </span>
            )}
          </div>

          {/* Chọn Đích Nộp: 2 Nút Lớn */}
          <div>
            <label className="block text-xs font-bold text-slate-700  mb-2">
              1. Chọn Nơi Nhận Tiền *
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setDestination('BANK')}
                className={`min-h-[54px] p-3 rounded-[var(--radius-lg)] border-2 font-bold flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
                  destination === 'BANK'
                    ? 'border-teal-600 bg-teal-50 text-teal-900'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <i className="ph ph-bank text-base text-teal-700"></i>
                  <span className="text-xs">Nộp vào Ngân Hàng</span>
                </div>
                <span className="text-[11px] text-slate-500 font-medium">Ghi sổ TK 1121</span>
              </button>

              <button
                type="button"
                onClick={() => setDestination('OFFICE_CASH')}
                className={`min-h-[54px] p-3 rounded-[var(--radius-lg)] border-2 font-bold flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
                  destination === 'OFFICE_CASH'
                    ? 'border-teal-600 bg-teal-50 text-teal-900'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <i className="ph ph-buildings text-base text-teal-700"></i>
                  <span className="text-xs">Nộp Quỹ Văn Phòng</span>
                </div>
                <span className="text-[11px] text-slate-500 font-medium">Ghi sổ TK 1111-VP</span>
              </button>
            </div>

            {/* Chọn ngân hàng nhận nếu đích là BANK */}
            {destination === 'BANK' && (
              <div className="mt-2.5 flex items-center gap-2">
                <span className="text-[11px] font-bold text-slate-500 shrink-0">Ngân hàng:</span>
                <div className="grid grid-cols-3 gap-1.5 flex-1">
                  {dynamicBankOptions.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setTargetBank(b.id)}
                      className={`min-h-[34px] py-1 px-1.5 rounded-[var(--radius-md)] text-[11px] font-bold border transition-colors cursor-pointer ${
                        targetBank === b.id
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Ô Nhập Số Tiền Cỡ Lớn + Chip Tự Điền Toàn Bộ Tồn Két */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold text-slate-700 ">
                2. Số Tiền Nộp (VNĐ) *
              </label>
              <button
                type="button"
                onClick={() => setAmount(String(currentSafeCash))}
                className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
                title="Nhấn để tự động điền toàn bộ tồn két hiện tại"
              >
                <i className="ph ph-lightning text-xs text-amber-600"></i>
                <span>Nộp toàn bộ tồn két</span>
              </button>
            </div>

            <div className="relative">
              <CurrencyInput
                min={0}
                emptyWhenZero
                placeholder="Nhập số tiền cần nộp..."
                value={amount}
                onChange={(val) => setAmount(val)}
                className="w-full min-h-[52px] px-4 py-2 bg-slate-50 border-2 border-slate-300 focus:border-teal-600 rounded-[var(--radius-md)] text-xl font-black text-slate-900 pr-12 focus:bg-white focus:outline-none"
              />
              <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                ₫
              </span>
            </div>

            {/* Gợi ý số tiền bằng chữ */}
            {Number(amount) > 0 && (
              <p className="text-[11px] text-teal-800 font-semibold mt-1">
                Số tiền: <b>{formatVND(amount)} ₫</b>
              </p>
            )}
          </div>

          {/* Chụp ảnh biên lai / giấy nộp tiền */}
          <div>
            <label className="block text-xs font-bold text-slate-700  mb-1.5">
              3. Giấy Nộp Tiền / Biên Lai Ngân Hàng
            </label>
            <div className="flex items-center gap-3">
              <label className="flex-1 min-h-[48px] px-3.5 py-2 bg-slate-50 hover:bg-slate-100 border-2 border-dashed border-slate-300 rounded-[var(--radius-lg)] text-xs font-bold text-slate-700 flex items-center justify-center gap-2 cursor-pointer transition-colors">
                <i className="ph ph-camera text-teal-600 text-base"></i>
                <span>{pendingReceiptFile ? '✓ Đã chụp biên lai' : 'Chụp ảnh giấy nộp tiền / biên lai'}</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => handlePhotoCapture(e.target.files?.[0])}
                />
              </label>

              {receiptPreviewUrl && (
                <div className="w-12 h-12 rounded-[var(--radius-md)] overflow-hidden border border-slate-300 shrink-0">
                  <img
                    src={receiptPreviewUrl}
                    alt="Biên lai"
                    className="w-full h-full object-cover"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Ghi chú thêm (tùy chọn) */}
          <div>
            <input
              type="text"
              placeholder="Ghi chú thêm (Số GD, giờ nộp...)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full min-h-[40px] px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs text-slate-800 focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        {/* Nút hành động cố định dưới cùng */}
        <div className="p-4 border-t border-slate-100 bg-slate-50 flex items-center gap-2.5 shrink-0">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[48px] bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-[var(--radius-md)] font-bold transition-colors cursor-pointer text-xs"
            >
              Hủy
            </button>
          )}

          <button
            type="button"
            disabled={isSubmitting || !amount || Number(amount) <= 0}
            onClick={handleSubmitDeposit}
            className="flex-2 min-h-[48px] bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 text-white rounded-[var(--radius-md)] font-black text-sm flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <i className="ph ph-spinner animate-spin text-base"></i>
                <span>Đang gửi báo nộp...</span>
              </>
            ) : (
              <>
                <i className="ph ph-paper-plane-tilt text-base"></i>
                <span>Báo Đã Nộp Tiền</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
