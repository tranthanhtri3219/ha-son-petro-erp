import React, { useState } from 'react';
import {
  ALLOWED_TT99_PARENT_CODES,
  buildCustomSubAccountRecord,
  suggestBankSubAccountCode,
} from '../utils/tt99CustomAccounts';

const PARENT_LABELS = {
  '111': '111 — Tiền mặt',
  '112': '112 — Tiền gửi ngân hàng',
  '131': '131 — Phải thu khách hàng',
  '133': '133 — Thuế GTGT khấu trừ',
  '138': '138 — Phải thu khác (1381/1388)',
  '141': '141 — Tạm ứng',
  '152': '152 — Nguyên liệu, vật liệu',
  '153': '153 — Công cụ, dụng cụ',
  '156': '156 — Hàng hóa (Xăng dầu/Nhớt)',
  '211': '211 — Tài sản cố định',
  '242': '242 — Chi phí trả trước',
  '331': '331 — Phải trả người bán',
  '333': '333 — Thuế phải nộp NN',
  '334': '334 — Phải trả người lao động',
  '338': '338 — Phải trả khác (3388/BHXH/BCC)',
  '341': '341 — Vay và nợ thuê tài chính',
  '411': '411 — Vốn chủ sở hữu',
  '511': '511 — Doanh thu bán hàng',
  '632': '632 — Giá vốn hàng bán',
  '635': '635 — Chi phí tài chính',
  '641': '641 — Chi phí bán hàng (Cửa hàng)',
  '642': '642 — Chi phí QLDN (Văn phòng)',
  '711': '711 — Thu nhập khác',
  '811': '811 — Chi phí khác',
};

/**
 * Tt99CustomAccountsPanel — Tự thiết kế Tiểu khoản kế toán chuẩn Thông tư 99/2025/TT-BTC
 * (Lưu bền vững trong system_configs.extra_config.custom_accounts trên Supabase)
 */
export default function Tt99CustomAccountsPanel({
  customAccounts = [],
  bankAccounts = [],
  onChangeCustomAccounts,
}) {
  const [parentCode, setParentCode] = useState('112');
  const [subCode, setSubCode] = useState('1121-');
  const [subName, setSubName] = useState('');
  const [reqPartner, setReqPartner] = useState(false);
  const [reqStation, setReqStation] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const safeList = Array.isArray(customAccounts) ? customAccounts : [];

  const handleParentChange = (nextParent) => {
    setParentCode(nextParent);
    setErrorMsg('');
    if (nextParent === '112') setSubCode('1121-');
    else if (nextParent === '138') {
      setSubCode('1388-');
      setReqPartner(true);
    } else if (nextParent === '338') {
      setSubCode('3388-');
      setReqPartner(true);
    } else {
      setSubCode(`${nextParent}-`);
    }
  };

  const handleAddAccount = () => {
    setErrorMsg('');
    try {
      const rec = buildCustomSubAccountRecord({
        code: subCode,
        name: subName,
        parentStandardCode: parentCode,
        requires_partner: reqPartner,
        requires_station: reqStation,
      });
      if (safeList.some((a) => String(a.code).toUpperCase() === rec.code)) {
        setErrorMsg(`Tiểu khoản "${rec.code}" đã tồn tại.`);
        return;
      }
      onChangeCustomAccounts?.([...safeList, rec]);
      setSubCode(`${parentCode === '112' ? '1121' : parentCode}-`);
      setSubName('');
    } catch (err) {
      setErrorMsg(err?.message || 'Không thể thêm tiểu khoản.');
    }
  };

  const handleRemove = (code) => {
    onChangeCustomAccounts?.(safeList.filter((a) => String(a.code).toUpperCase() !== String(code).toUpperCase()));
  };

  const handleAutoCreateFromBanks = () => {
    setErrorMsg('');
    const banks = Array.isArray(bankAccounts) ? bankAccounts : [];
    if (banks.length === 0) {
      setErrorMsg('Chưa có Tài khoản Ngân hàng nào được khai báo ở mục Ngân hàng & Tín dụng.');
      return;
    }

    const existingCodes = new Set(safeList.map((a) => String(a.code).toUpperCase()));
    const additions = [];
    banks.forEach((b, idx) => {
      const bankLabel = b.shortName || b.bank_name || b.bankName || `NH${idx + 1}`;
      const accNo = b.account_no || b.accountNumber || b.account_number || '';
      const declaredSub = String(b.sub_account || b.accountCode || '').trim().toUpperCase();
      const generatedCode = declaredSub && declaredSub.startsWith('112')
        ? declaredSub
        : suggestBankSubAccountCode(bankLabel, accNo);
      if (existingCodes.has(generatedCode)) return;
      existingCodes.add(generatedCode);
      additions.push(
        buildCustomSubAccountRecord({
          code: generatedCode,
          name: `Tiền gửi ${bankLabel}${accNo ? ` (STK ...${String(accNo).slice(-4)})` : ''}`,
          parentStandardCode: '112',
          requires_partner: false,
          requires_station: false,
        })
      );
    });

    if (additions.length === 0) {
      setErrorMsg('Tất cả tài khoản ngân hàng đã có tiểu khoản 1121 tương ứng.');
      return;
    }
    onChangeCustomAccounts?.([...safeList, ...additions]);
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <i className="ph ph-tree-structure text-teal-600 text-lg" />
            <span>Tự Thiết Kế Tiểu Khoản Kế Toán Chuẩn Thông Tư 99/2025/TT-BTC</span>
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">
            TT99 bỏ quy định cứng TK cấp 2 — anh tự mở tiểu khoản riêng cho 4 Ngân hàng (<code>1121-VCB</code>, <code>1121-ACB</code>…),{' '}
            <code>1388</code>, <code>3388</code>. Khi lập BCTC, hệ thống tự gộp đúng về Tài khoản Cấp 1. Công nợ <code>131/331/1388/3388</code> theo dõi chi tiết theo <strong>Mã đối tượng</strong>.
          </p>
        </div>

        <button
          type="button"
          onClick={handleAutoCreateFromBanks}
          className="px-3 py-1.5 rounded-lg text-xs font-bold border border-teal-300 bg-teal-50 text-teal-800 hover:bg-teal-100 flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          <i className="ph ph-bank text-sm" />
          <span>Tự tạo 1121-... từ {bankAccounts?.length || 0} TK Ngân hàng</span>
        </button>
      </div>

      {/* Form thêm tiểu khoản mới */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
        <div className="md:col-span-3">
          <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">TK Cấp 1 Cha (TT99)</label>
          <select
            value={parentCode}
            onChange={(e) => handleParentChange(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold"
          >
            {ALLOWED_TT99_PARENT_CODES.map((c) => (
              <option key={c} value={c}>
                {PARENT_LABELS[c] || c}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-3">
          <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">Mã tiểu khoản tự đặt</label>
          <input
            type="text"
            value={subCode}
            onChange={(e) => setSubCode(e.target.value.toUpperCase())}
            placeholder="VD: 1121-VCB-1234"
            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-mono font-bold"
          />
        </div>

        <div className="md:col-span-4">
          <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">Tên tiểu khoản</label>
          <input
            type="text"
            value={subName}
            onChange={(e) => setSubName(e.target.value)}
            placeholder="VD: Tiền gửi Vietcombank - CN TP.HCM"
            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
          />
        </div>

        <div className="md:col-span-2 flex items-end">
          <button
            type="button"
            onClick={handleAddAccount}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
          >
            + Thêm TK
          </button>
        </div>

        <div className="md:col-span-12 flex flex-wrap items-center gap-4 pt-1 text-[11px] text-slate-600">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={reqPartner} onChange={(e) => setReqPartner(e.target.checked)} />
            <span>Bắt buộc theo dõi chi tiết Đối tượng (Khách/NCC/Cá nhân — nên bật cho 1388, 3388)</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={reqStation} onChange={(e) => setReqStation(e.target.checked)} />
            <span>Gắn chi tiết Cửa hàng (CH01/CH02)</span>
          </label>
        </div>
      </div>

      {errorMsg && (
        <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
          {errorMsg}
        </div>
      )}

      {/* Bảng danh sách tiểu khoản đã mở */}
      {safeList.length === 0 ? (
        <div className="p-4 rounded-lg border border-dashed border-slate-300 text-center text-xs text-slate-500">
          Chưa mở thêm tiểu khoản riêng nào. Anh có thể bấm nút <strong>Tự tạo 1121-... từ TK Ngân hàng</strong> hoặc thêm trực tiếp ở trên (nhớ bấm <strong>Lưu Cấu Hình</strong> cuối trang).
        </div>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="text-left px-3 py-2">Mã tiểu khoản</th>
                <th className="text-left px-3 py-2">TK Cấp 1 (BCTC)</th>
                <th className="text-left px-3 py-2">Tên tiểu khoản</th>
                <th className="text-center px-3 py-2">Chi tiết</th>
                <th className="text-right px-3 py-2 w-16">Xóa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {safeList.map((acc) => (
                <tr key={acc.code} className="hover:bg-slate-50/70">
                  <td className="px-3 py-2 font-mono font-bold text-teal-800">{acc.code}</td>
                  <td className="px-3 py-2 font-mono text-slate-600">{acc.parentStandardCode}</td>
                  <td className="px-3 py-2 font-medium text-slate-800">{acc.name}</td>
                  <td className="px-3 py-2 text-center space-x-1">
                    {acc.requires_partner && (
                      <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold">
                        Theo Đối tượng
                      </span>
                    )}
                    {acc.requires_station && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 text-[10px] font-bold">
                        Theo Cửa hàng
                      </span>
                    )}
                    {!acc.requires_partner && !acc.requires_station && (
                      <span className="text-[10px] text-slate-400">Toàn công ty</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleRemove(acc.code)}
                      className="text-rose-600 hover:text-rose-800 font-semibold cursor-pointer"
                    >
                      Xóa
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
