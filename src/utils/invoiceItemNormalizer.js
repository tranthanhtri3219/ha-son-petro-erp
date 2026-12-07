/**
 * invoiceItemNormalizer.js — Chuẩn hóa danh sách mặt hàng chi tiết trên Hóa đơn Mua/Bán
 * phục vụ hiển thị bảng, in PNK (01-VT), PXK (02-VT), Sổ NXT và Tính Giá Vốn BQGQ.
 * Pure utility: không gọi network, không phụ thuộc React hay localStorage.
 */

import { matchFuelItem, STANDARD_FUELS } from './fuelMatcher.js';

const GENERIC_ITEM_NAME_RE = /^(hàng hóa,?\s*dịch vụ|hang hoa,?\s*dich vu|hàng hóa\s*\/\s*dịch vụ.*|hàng hóa bán ra|dịch vụ mua vào)$/i;

export function parseRawInvoiceItems(rawItems) {
  if (Array.isArray(rawItems)) return rawItems.filter(Boolean);
  if (typeof rawItems === 'string' && rawItems.trim()) {
    try {
      const parsed = JSON.parse(rawItems);
      return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Chuẩn hóa từng dòng hàng trên purchase_invoices / sales_invoices thành cấu trúc in PNK/PXK đầy đủ.
 */
export function normalizeInvoiceLineItems(
  invoice,
  { fallbackDesc = 'Hàng hóa / Dịch vụ', fallbackAmount = 0, itemsCatalog = [] } = {}
) {
  const rawList = parseRawInvoiceItems(invoice?.items);
  const envTax = Number(invoice?.env_tax_amount || 0);
  const subtotal = Number(
    invoice?.subtotal_amount ?? invoice?.pre_tax_amount ?? invoice?.amount_before_vat ?? fallbackAmount ?? 0
  );
  const invoiceBaseCost = Math.round(subtotal + envTax);

  if (rawList.length > 0) {
    const mapped = rawList.map((it, idx) => {
      const rawCode = String(it?.code || it?.item_code || '').trim();
      const rawName = String(it?.name || it?.item_name || it?.description || '').trim();
      const byCode = rawCode ? matchFuelItem(rawCode, itemsCatalog) : null;
      const byName = rawName ? matchFuelItem(rawName, itemsCatalog) : null;
      const matched = byCode?.is_fuel ? byCode : byName?.is_fuel ? byName : null;

      const isGenericName = !rawName || GENERIC_ITEM_NAME_RE.test(rawName);
      const displayName =
        isGenericName && matched?.is_fuel
          ? matched.fuel_name || STANDARD_FUELS[matched.fuel_type]?.fuel_name || rawCode
          : rawName || matched?.fuel_name || rawCode || fallbackDesc;

      const qty = Number(it?.quantity ?? it?.qty ?? it?.actual_qty ?? it?.liters ?? 0);
      const rawLineAmt = Number(
        it?.pre_tax_amount ??
          it?.amount ??
          it?.total_before_tax ??
          (qty > 0 && Number(it?.unit_price || 0) > 0 ? qty * Number(it.unit_price) : 0)
      );
      const lineAmt = Math.round(rawLineAmt);
      const unitPrice =
        Number(it?.unit_price || 0) > 0
          ? Number(it.unit_price)
          : qty > 0 && lineAmt > 0
            ? Number((lineAmt / qty).toFixed(2))
            : lineAmt;

      const unit =
        String(it?.unit || it?.unit_name || '').trim() ||
        (matched?.is_fuel ? 'Lít' : qty > 0 ? 'ĐVT' : 'Lô');

      return {
        line_no: Number(it?.line_no || idx + 1),
        item_code: rawCode || matched?.item_code || '',
        item_name: displayName,
        fuel_type: matched?.is_fuel ? matched.fuel_type : '',
        is_fuel: Boolean(matched?.is_fuel),
        unit,
        doc_qty: qty > 0 ? qty : 1,
        actual_qty: qty > 0 ? qty : 1,
        raw_qty: qty,
        unit_price: Math.round(unitPrice),
        exact_unit_price: unitPrice,
        amount: lineAmt,
      };
    });

    // Nếu hóa đơn có thuế BVMT tách riêng trên header mà tổng dòng hàng chưa bao gồm BVMT -> phân bổ vào dòng xăng dầu
    const sumLines = mapped.reduce((s, l) => s + Number(l.amount || 0), 0);
    if (envTax > 0 && sumLines > 0 && Math.abs(sumLines + envTax - invoiceBaseCost) <= Math.max(100, invoiceBaseCost * 0.005)) {
      const fuelLines = mapped.filter((l) => l.is_fuel && l.raw_qty > 0);
      const totalFuelLiters = fuelLines.reduce((s, l) => s + l.raw_qty, 0);
      if (totalFuelLiters > 0) {
        let allocated = 0;
        fuelLines.forEach((l, i) => {
          const share =
            i === fuelLines.length - 1
              ? Math.round(envTax - allocated)
              : Math.round((envTax * l.raw_qty) / totalFuelLiters);
          allocated += share;
          l.amount = Math.round(l.amount + share);
          l.exact_unit_price = Number((l.amount / l.raw_qty).toFixed(2));
          l.unit_price = Math.round(l.exact_unit_price);
        });
      }
    }

    // Nếu 1 dòng duy nhất chưa có amount nhưng hóa đơn có invoiceBaseCost > 0
    if (mapped.length === 1 && mapped[0].amount <= 0 && invoiceBaseCost > 0) {
      mapped[0].amount = invoiceBaseCost;
      if (mapped[0].raw_qty > 0) {
        mapped[0].exact_unit_price = Number((invoiceBaseCost / mapped[0].raw_qty).toFixed(2));
        mapped[0].unit_price = Math.round(mapped[0].exact_unit_price);
      } else {
        mapped[0].unit_price = invoiceBaseCost;
      }
    }

    return mapped;
  }

  const fallbackQty = Number(invoice?.quantity || invoice?.liters || 0);
  const fallbackUnitPrice =
    Number(invoice?.unit_price || 0) > 0
      ? Number(invoice.unit_price)
      : fallbackQty > 0 && invoiceBaseCost > 0
        ? invoiceBaseCost / fallbackQty
        : invoiceBaseCost;

  return [
    {
      line_no: 1,
      item_code: String(invoice?.item_code || '').trim(),
      item_name: String(invoice?.item_description || invoice?.fuel_name || invoice?.note || fallbackDesc).trim(),
      fuel_type: '',
      is_fuel: false,
      unit: fallbackQty > 0 ? 'Lít' : 'Lô',
      doc_qty: fallbackQty > 0 ? fallbackQty : 1,
      actual_qty: fallbackQty > 0 ? fallbackQty : 1,
      raw_qty: fallbackQty,
      unit_price: Math.round(fallbackUnitPrice),
      exact_unit_price: fallbackUnitPrice,
      amount: invoiceBaseCost || Math.round(Number(invoice?.total_amount || 0)),
    },
  ];
}

/**
 * Tạo chuỗi tóm tắt mặt hàng hiển thị gọn trên bảng Mua hàng / Bán hàng.
 */
export function buildInvoiceItemSummary(lineItems = [], fallbackDesc = 'Hàng hóa / Dịch vụ') {
  if (!Array.isArray(lineItems) || lineItems.length === 0) return fallbackDesc;
  const first = lineItems[0];
  const qtyText =
    first.raw_qty > 0
      ? ` (${Number(first.raw_qty).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} ${first.unit || ''})`.trim()
      : '';
  const extra = lineItems.length > 1 ? ` + ${lineItems.length - 1} mặt hàng` : '';
  return `${first.item_name}${qtyText ? ` ${qtyText}` : ''}${extra}`.trim();
}

/**
 * Trích xuất các dòng phát sinh nhiên liệu (xăng dầu) từ 1 hóa đơn mua vào / bán ra
 * để đưa vào Engine Tính Giá Vốn BQGQ & Sổ Nhập-Xuất-Tồn.
 */
export function extractFuelMovementsFromInvoice(invoice, itemsCatalog = []) {
  const lines = normalizeInvoiceLineItems(invoice, { itemsCatalog });
  return lines
    .filter((l) => l.is_fuel && l.fuel_type && l.raw_qty > 0)
    .map((l) => ({
      fuel_type: l.fuel_type,
      item_code: l.fuel_type,
      fuel_name: STANDARD_FUELS[l.fuel_type]?.fuel_name || l.item_name,
      liters: l.raw_qty,
      amount: l.amount,
      unit_price: l.exact_unit_price,
      invoice_no: invoice?.invoice_no || '',
      invoice_date: (invoice?.invoice_date || '').slice(0, 10),
      station_id: invoice?.station_id || null,
      station_code: invoice?.station_code || '',
    }));
}
