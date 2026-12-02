import React from 'react';
import { getLastDayOfMonth } from '../utils/vnDate';
import { Badge, Button } from './ui/IndustrialUI';

/**
 * Component AccountingHealthCheckWidget: Bộ Kiểm Tra Đối Chiếu Sổ Sách Tự Động (8 Chốt Chặn TT99)
 * Dùng chung giữa Tab 5 (COA_LOCK) và Tab 6 (CLOSING) trong GeneralAccounting
 */
export default function AccountingHealthCheckWidget({
  healthCheckResult,
  isScanningHealth = false,
  onRunHealthCheck,
  expandedCheckId,
  setExpandedCheckId,
  onJumpToFix,
  showLockAction = false,
  onLockDate,
  periodMonth = '2026-11',
  userRole = 'ACCOUNTANT',
}) {
  const totalCount = healthCheckResult?.totalCount || 8;
  const passedCount = healthCheckResult?.passedCount ?? 0;
  const warningCount = healthCheckResult?.warningCount || 0;
  const errorCount = healthCheckResult?.errorCount || 0;
  const unverifiedCount = healthCheckResult?.unverifiedCount || 0;

  const defaultChecks = [
    { id: 1, title: '1. Cân đối CĐPS & Âm Quỹ Tiền Mặt (TK 111)', status: 'UNVERIFIED', summary: 'Kiểm tra Tổng Nợ = Tổng Có từng chứng từ và số dư quỹ tiền mặt từng ngày.' },
    { id: 2, title: '2. Khớp Doanh Thu Sổ Cái (5111) và M-Invoice', status: 'UNVERIFIED', summary: 'Đối chiếu phát sinh Có TK 5111 với tổng hóa đơn bán ra hợp lệ.' },
    { id: 3, title: '3. Khớp Tồn Kho Sổ Cái (1561) và Sổ Chi Tiết VTHH (S10-DN)', status: 'UNVERIFIED', summary: 'So sánh dư Nợ 1561 với báo cáo NXT kho xăng dầu S10-DN và tồn từng bồn.' },
    { id: 4, title: '4. Tiền Nộp Trạm Chờ Xác Nhận & Công Nợ Quẹt Thẻ (131-POS)', status: 'UNVERIFIED', summary: 'Kiểm tra lệnh nộp tiền trạm PENDING_CONFIRM > 3 ngày và số dư 131-POS.' },
    { id: 5, title: '5. Rủi Ro Thuế Đầu Vào Ngưỡng 5.000.000 đ (Điều kiện KTT)', status: 'UNVERIFIED', summary: 'Quét hóa đơn đầu vào >= 5tr thanh toán tiền mặt nhưng khấu trừ thuế.' },
    { id: 6, title: '6. Tạm Ứng TK 141 Quá Hạn Hoàn Ứng (> 15 Ngày)', status: 'UNVERIFIED', summary: 'Rà soát các khoản chi tạm ứng #TU chưa thanh toán quá 15 ngày.' },
    { id: 7, title: '7. Tính Liên Tục Của Số Hiệu Chứng Từ (voucherVault)', status: 'UNVERIFIED', summary: 'Phát hiện trùng lặp hoặc nhảy cóc số hiệu chứng từ trong kho lưu trữ.' },
    { id: 8, title: '8. Số Dư Lẻ Làm Tròn 131-KL & Khớp Nợ 632 với Có 1561/1562', status: 'UNVERIFIED', summary: 'Kiểm tra số dư 131-KL và đối chiếu Nợ 632 với Có 1561 + phân bổ Có 1562.' },
  ];

  const checksList = healthCheckResult?.results || defaultChecks;

  return (
    <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] overflow-hidden">
      <div className="px-4 py-3.5 border-b border-[var(--line)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
            <i className="ph ph-shield-check text-[16px] leading-none" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="erp-card-title">
                Kiểm tra đối chiếu sổ sách trước khóa kỳ ({totalCount} chốt chặn)
              </h3>
              <Badge tone="teal" variant="soft">
                TT 99 & Luật KT 88
              </Badge>
            </div>
            <p className="text-[12px] leading-5 text-[var(--mute)] mt-0.5">
              Rà soát tự động trước khóa sổ: CĐPS, âm quỹ tiền mặt, khớp DT 5111, kho 1561, nộp trạm/POS, thuế &ge; 5tr, kho chứng từ và 131-KL.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {healthCheckResult && (
            <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
              <Badge tone="ok" variant="soft">
                {passedCount}/{totalCount} Đạt
              </Badge>
              {warningCount > 0 && (
                <Badge tone="fuel" variant="soft">
                  {warningCount} Cảnh báo
                </Badge>
              )}
              {unverifiedCount > 0 && (
                <Badge tone="neutral" variant="soft">
                  {unverifiedCount} Chưa kiểm
                </Badge>
              )}
              {errorCount > 0 && (
                <Badge tone="flame" variant="soft">
                  {errorCount} Lỗi
                </Badge>
              )}
            </div>
          )}

          <Button
            variant="primary"
            size="md"
            icon={isScanningHealth ? 'ph-spinner' : 'ph-lightning'}
            disabled={isScanningHealth}
            onClick={onRunHealthCheck}
          >
            {isScanningHealth ? 'Đang quét...' : `Quét kiểm tra (${totalCount} mục)`}
          </Button>

          {showLockAction && userRole === 'DIRECTOR' && (
            <Button
              variant="danger"
              size="md"
              icon="ph-lock-key"
              onClick={() => onLockDate && onLockDate(getLastDayOfMonth(periodMonth))}
            >
              Khóa sổ kỳ {periodMonth}
            </Button>
          )}
        </div>
      </div>

      {/* Danh sách các chốt chặn theo chuẩn hàng 1px --line */}
      <div className="divide-y divide-[var(--line)]">
        {checksList.map((chk) => {
          const isExpanded = expandedCheckId === chk.id;
          const isErr = chk.status === 'ERROR';
          const isWarn = chk.status === 'WARNING';
          const isUnverified = chk.status === 'UNVERIFIED';

          const statusTone = isErr ? 'flame' : isWarn ? 'fuel' : isUnverified ? 'neutral' : 'ok';
          const statusLabel = isErr ? 'Lỗi' : isWarn ? 'Cảnh báo' : isUnverified ? 'Chưa kiểm' : 'Đạt';
          const statusIcon = isErr
            ? 'ph-x-circle'
            : isWarn
            ? 'ph-warning-circle'
            : isUnverified
            ? 'ph-minus-circle'
            : 'ph-check-circle';

          return (
            <div key={chk.id} className="px-4 py-3 hover:bg-[var(--surface-muted)] transition-colors">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <span
                    className={`mt-0.5 w-6 h-6 rounded-[var(--radius-sm)] flex items-center justify-center shrink-0 ${
                      isErr
                        ? 'bg-[var(--flame-soft)] text-[var(--flame)]'
                        : isWarn
                        ? 'bg-[var(--fuel-soft)] text-[var(--ink)]'
                        : isUnverified
                        ? 'bg-[var(--surface-muted)] text-[var(--mute)]'
                        : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                    }`}
                  >
                    <i className={`ph ${statusIcon} text-[14px] leading-none`} aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold leading-5 text-[var(--ink)]">
                        {chk.title}
                      </span>
                      <Badge tone={statusTone} variant="soft">
                        {statusLabel}
                      </Badge>
                    </div>
                    <div className="text-[12px] leading-5 text-[var(--mute)] mt-0.5">
                      {chk.summary}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                  {chk.details && chk.details.length > 0 && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={isExpanded ? 'ph-caret-up' : 'ph-caret-down'}
                      onClick={() => setExpandedCheckId && setExpandedCheckId(isExpanded ? null : chk.id)}
                    >
                      Chi tiết ({chk.details.length})
                    </Button>
                  )}
                  {onJumpToFix && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon="ph-arrow-square-out"
                      onClick={() => onJumpToFix(chk)}
                    >
                      Xử lý
                    </Button>
                  )}
                </div>
              </div>

              {isExpanded && (chk.details?.length > 0 || chk.offendingDocs?.length > 0 || chk.fixGuide) && (
                <div className="mt-3 pt-3 border-t border-[var(--line)] space-y-2.5 pl-8">
                  {chk.details?.map((d, dIdx) => (
                    <div key={dIdx} className="flex items-start gap-2 text-[12px] leading-5 text-[var(--ink-2)]">
                      <span className="text-[var(--flame)] font-semibold">•</span>
                      <span>{d}</span>
                    </div>
                  ))}
                  {chk.offendingDocs && chk.offendingDocs.length > 0 && (
                    <div className="bg-[var(--flame-soft)] border border-[var(--flame)] rounded-[var(--radius-md)] overflow-hidden">
                      <div className="px-3 py-2 border-b border-[var(--flame)] text-[11px] font-semibold text-[var(--flame)]">
                        Danh sách chứng từ / tài khoản cần kiểm tra ({chk.offendingDocs.length})
                      </div>
                      <div className="erp-table-wrap bg-[var(--surface)]">
                        <table className="erp-table">
                          <thead>
                            <tr>
                              <th>Số CT / TK</th>
                              <th>Ngày</th>
                              <th>Đối tác / Bộ phận</th>
                              <th className="num">Số tiền</th>
                              <th>Chi tiết sai lệch</th>
                            </tr>
                          </thead>
                          <tbody>
                            {chk.offendingDocs.map((doc, idx) => (
                              <tr key={idx}>
                                <td className="erp-mono font-semibold text-[var(--flame)] whitespace-nowrap">
                                  {doc.docNo}
                                </td>
                                <td className="erp-mono whitespace-nowrap">{doc.date || '—'}</td>
                                <td>{doc.party || '—'}</td>
                                <td className="num font-semibold whitespace-nowrap">
                                  {Number(doc.amount || 0).toLocaleString('vi-VN')} ₫
                                </td>
                                <td>{doc.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                  {chk.fixGuide && (
                    <div className="p-2.5 bg-[var(--teal-soft)] border border-[var(--line)] rounded-[var(--radius-md)] text-[12px] leading-5 text-[var(--ink)] flex items-start gap-2">
                      <i className="ph ph-wrench text-[14px] text-[var(--teal)] shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        <b>Cách xử lý:</b> {chk.fixGuide}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
