/**
 * xmlInvoiceParser.js - Bộ đọc & Bóc tách Hóa đơn Điện tử XML chuẩn Đầu Mối Xăng Dầu
 * Tuân thủ Thông tư 78/2021/TT-BTC, Nghị định 123/2020/NĐ-CP và Chế độ kế toán TT 99/2025/TT-BTC
 *
 * Bảo mật & Toàn vẹn:
 * 1. Đọc theo đường dẫn cấu trúc XML (HDon/DLHDon/TTChung, NBan, NMua, DSHHDVu/HHDVu, TToan), bỏ fallback thẻ ngắn mơ hồ ('So', 'Ten', 'Ngay').
 * 2. Đối chiếu chặt tổng tiền các dòng Σ(ThTien + TThue + BVMT − CK) với TgTTTBSo/TgTTToan (lệch > 1đ -> TỪ CHỐI NHẬP valid:false).
 * 3. Kiểm tra định dạng MST người bán, tính chất hóa đơn TCHDon và không gán mù mặt hàng lạ thành RON95_III.
 */

import { matchFuelItem } from './fuelMatcher.js';
import { getTodayVN } from './vnDate.js';

function decodeXmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function findBalancedTagInners(xmlStr = '', tagName = '') {
  const results = [];
  if (!xmlStr || !tagName) return results;
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?>`, 'gi');
  const closeTag = `</${tagName}>`;
  const anySameRe = new RegExp(`</?${tagName}(?:\\s[^>]*)?>`, 'gi');

  let match;
  while ((match = openRe.exec(xmlStr)) !== null) {
    const openEnd = match.index + match[0].length;
    anySameRe.lastIndex = openEnd;
    let depth = 1;
    let token;
    let foundEnd = -1;
    while ((token = anySameRe.exec(xmlStr)) !== null) {
      if (token[0].startsWith('</')) {
        depth--;
        if (depth === 0) {
          foundEnd = token.index;
          break;
        }
      } else if (!token[0].endsWith('/>')) {
        depth++;
      }
    }
    if (foundEnd !== -1) {
      results.push(xmlStr.slice(openEnd, foundEnd));
      openRe.lastIndex = foundEnd + closeTag.length;
    }
  }
  return results;
}

function createLightNode(xmlSnippet = '') {
  return {
    __rawXml: xmlSnippet,
    textContent: decodeXmlEntities(String(xmlSnippet).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()),
    getElementsByTagName: (tagName) => {
      return findBalancedTagInners(xmlSnippet, tagName).map((inner) => createLightNode(inner));
    },
  };
}

function createLightXmlDoc(xmlStr) {
  return createLightNode(xmlStr);
}

function getPathNodes(rootNode, pathTags = []) {
  if (!rootNode || !Array.isArray(pathTags) || pathTags.length === 0) return [];
  let currentNodes = [rootNode];
  for (const tag of pathTags) {
    const nextNodes = [];
    currentNodes.forEach((n) => {
      if (typeof n.getElementsByTagName === 'function') {
        const found = Array.from(n.getElementsByTagName(tag));
        nextNodes.push(...found);
      }
    });
    currentNodes = nextNodes;
    if (currentNodes.length === 0) break;
  }
  return currentNodes;
}

function getFirstPathText(rootNode, candidatePaths = []) {
  for (const pathTags of candidatePaths) {
    const nodes = getPathNodes(rootNode, pathTags);
    if (nodes.length > 0) {
      const txt = (nodes[0].textContent || '').trim();
      if (txt) return txt;
    }
  }
  return '';
}

function getTagText(parent, tagName) {
  if (!parent) return '';
  if (typeof parent.getElementsByTagName === 'function') {
    const el = parent.getElementsByTagName(tagName)[0];
    return el ? (el.textContent || '').trim() : '';
  }
  return '';
}

function getTagElements(parent, tagName) {
  if (!parent) return [];
  if (typeof parent.getElementsByTagName === 'function') {
    return Array.from(parent.getElementsByTagName(tagName));
  }
  return [];
}

export function isBvmtLine(name = '', code = '') {
  const upper = `${name} ${code}`.toUpperCase();
  return (
    upper.includes('BVMT') ||
    upper.includes('BẢO VỆ MÔI TRƯỜNG') ||
    upper.includes('BAO VE MOI TRUONG') ||
    upper.includes('THUẾ MÔI TRƯỜNG') ||
    upper.includes('THUE MOI TRUONG') ||
    upper.includes('PHI BVMT')
  );
}

export function isDiscountLine(tChat = '', name = '', amount = 0) {
  if (String(tChat) === '3') return true;
  if (Number(amount) < 0) return true;
  const upper = String(name).toUpperCase();
  return (
    upper.includes('CHIẾT KHẤU') ||
    upper.includes('CHIET KHAU') ||
    upper.includes('GIẢM TRỪ') ||
    upper.includes('GIAM TRU') ||
    upper.includes('CKTM')
  );
}

export function isValidTaxCodeFormat(mst = '') {
  const clean = String(mst || '').trim();
  return /^\d{10}(-\d{3})?$/.test(clean);
}

/**
 * Parser chính đọc nội dung file XML Hóa đơn Điện tử Đầu vào
 * @param {string} xmlText Chuỗi XML thô
 * @param {string} fileName Tên file đính kèm
 * @param {object} options { suppliers, itemsCatalog, customCategories }
 */
export function parseSupplierFuelXmlInvoice(xmlText = '', fileName = '', options = {}) {
  if (!xmlText || typeof xmlText !== 'string') {
    throw new Error('Dữ liệu XML không hợp lệ hoặc rỗng');
  }

  const { suppliers = [], itemsCatalog = [], customCategories = [] } = options || {};

  const sanitizedXmlText = xmlText
    .replace(/^\uFEFF/, '')
    .replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');

  let doc;
  if (typeof globalThis !== 'undefined' && globalThis.DOMParser) {
    const parser = new globalThis.DOMParser();
    doc = parser.parseFromString(sanitizedXmlText, 'text/xml');
  } else if (typeof window !== 'undefined' && window.DOMParser) {
    const parser = new window.DOMParser();
    doc = parser.parseFromString(sanitizedXmlText, 'text/xml');
  } else {
    doc = createLightXmlDoc(sanitizedXmlText);
  }

  const parserError = doc.getElementsByTagName('parsererror')[0];
  if (parserError) {
    throw new Error(`Lỗi cấu trúc cú pháp XML: ${parserError.textContent}`);
  }

  // =========================================================================
  // 1. ĐỌC THÔNG TIN THEO ĐƯỜNG DẪN CẤU TRÚC XML CHUẨN (Bỏ thẻ ngắn 'So'/'Ten'/'Ngay')
  // =========================================================================
  const serial =
    getFirstPathText(doc, [
      ['TTChung', 'KHHDon'],
      ['TTChung', 'KHMSHDon'],
      ['TTChung', 'KyHieu'],
      ['KHHDon'],
      ['KHMSHDon'],
    ]) || '1C26TPL';

  const invoiceNo = getFirstPathText(doc, [
    ['TTChung', 'SHDon'],
    ['TTChung', 'SoHDon'],
    ['SHDon'],
    ['SoHDon'],
  ]);

  const rawInvoiceDate = getFirstPathText(doc, [
    ['TTChung', 'NLap'],
    ['TTChung', 'NgayLap'],
    ['NLap'],
    ['NgayLap'],
  ]);
  const invoiceDate = rawInvoiceDate ? rawInvoiceDate.slice(0, 10) : getTodayVN();

  const sellerName =
    getFirstPathText(doc, [
      ['NBan', 'Ten'],
      ['NBan', 'TenNBan'],
      ['NBan', 'TenNMBan'],
      ['TenNBan'],
      ['TenNMBan'],
    ]) || 'Nhà cung cấp xăng dầu đầu mối';

  const sellerTaxCode = getFirstPathText(doc, [
    ['NBan', 'MST'],
    ['NBan', 'MSTNBan'],
    ['NBan', 'MSTNMBan'],
    ['MSTNBan'],
    ['MSTNMBan'],
  ]);

  const sellerAddress = getFirstPathText(doc, [
    ['NBan', 'DChi'],
    ['NBan', 'DChiNBan'],
    ['DChiNBan'],
    ['DChiNMBan'],
  ]);

  const buyerName = getFirstPathText(doc, [
    ['NMua', 'Ten'],
    ['NMua', 'TenNMua'],
    ['TenNMua'],
  ]);
  const buyerTaxCode = getFirstPathText(doc, [
    ['NMua', 'MST'],
    ['NMua', 'MSTNMua'],
    ['MSTNMua'],
  ]);
  const buyerAddress = getFirstPathText(doc, [
    ['NMua', 'DChi'],
    ['NMua', 'DChiNMua'],
    ['DChiNMua'],
  ]);

  const sellerTaxValid = isValidTaxCodeFormat(sellerTaxCode);
  const supplierExistsInCatalog =
    Array.isArray(suppliers) && suppliers.length > 0 && sellerTaxCode
      ? suppliers.some((s) => String(s.tax_code || '').trim() === sellerTaxCode)
      : null;
  const isNewSupplierWarning = supplierExistsInCatalog === false;

  // Nhận diện tính chất & trạng thái hóa đơn
  const tchatHDon =
    getFirstPathText(doc, [['TTChung', 'TCHDon'], ['TCHDon'], ['LoaiHDon']]) || '1';
  const invoiceStatusTag = getFirstPathText(doc, [['TTChung', 'TTHDon'], ['TTHDon']]) || '';
  const invoiceTitle = getFirstPathText(doc, [['TTChung', 'THDon'], ['THDon']]) || '';
  const isAdjustmentDecrease =
    tchatHDon === '2' ||
    invoiceTitle.toUpperCase().includes('ĐIỀU CHỈNH GIẢM') ||
    invoiceTitle.toUpperCase().includes('DIEU CHINH GIAM') ||
    invoiceTitle.toUpperCase().includes('CHIẾT KHẤU THƯƠNG MẠI');
  const isCancelledOrReplaced =
    tchatHDon === '3' ||
    tchatHDon === '4' ||
    ['2', '3', '4', 'CANCELLED', 'REPLACED'].includes(invoiceStatusTag.toUpperCase());

  // =========================================================================
  // 2. BÓC TÁCH CHI TIẾT DÒNG HÀNG & THUẾ BVMT
  // =========================================================================
  const dsNodes = getPathNodes(doc, ['DSHHDVu', 'HHDVu']);
  const hhdvuNodes = dsNodes.length > 0 ? dsNodes : getTagElements(doc, 'HHDVu');

  const fuelLines = [];
  const separateBvmtLines = [];
  const separateDiscountLines = [];
  const otherLines = [];

  let inlineBvmtTotalD2 = 0;
  let hasAnyLineVatTag = false;

  hhdvuNodes.forEach((node, index) => {
    const lineName =
      getTagText(node, 'THHDVu') || getTagText(node, 'TenHHDVu') || `Dòng hàng ${index + 1}`;
    const lineCode = getTagText(node, 'MHHDVu') || getTagText(node, 'MaHHDVu') || '';
    const unitName = getTagText(node, 'DVTinh') || 'Lít';
    const quantity = Number(getTagText(node, 'SoLuong') || getTagText(node, 'SLuong') || 0);
    const unitPrice = Number(getTagText(node, 'DonGia') || getTagText(node, 'DGia') || 0);
    const preTaxAmount = Number(getTagText(node, 'ThTien') || getTagText(node, 'ThanhTien') || 0);
    const vatRateStr = getTagText(node, 'TSuat') || getTagText(node, 'ThueSuat') || '10';
    const rawVatStr = getTagText(node, 'TThue') || getTagText(node, 'TienThue');
    if (rawVatStr !== '') hasAnyLineVatTag = true;
    const vatAmount = Number(rawVatStr || 0);
    const tChat = getTagText(node, 'TChat') || '1';

    const bvmtInLine =
      Number(getTagText(node, 'TThueBVMT') || 0) ||
      Number(getTagText(node, 'TienBVMT') || 0) ||
      Number(getTagText(node, 'TBVMT') || 0);
    if (bvmtInLine > 0) {
      inlineBvmtTotalD2 += bvmtInLine;
    }

    if (isBvmtLine(lineName, lineCode)) {
      separateBvmtLines.push({
        index,
        name: lineName,
        code: lineCode,
        amount: Math.abs(preTaxAmount),
        vatAmount,
      });
    } else if (isDiscountLine(tChat, lineName, preTaxAmount)) {
      separateDiscountLines.push({
        index,
        name: lineName,
        amount: Math.abs(preTaxAmount),
        vatAmount: Math.abs(vatAmount),
      });
    } else {
      const upperNameCode = `${lineName} ${lineCode}`.toUpperCase();
      const isNonFuelServiceOrLube =
        upperNameCode.includes('CƯỚC') ||
        upperNameCode.includes('CUOC') ||
        upperNameCode.includes('VẬN CHUYỂN') ||
        upperNameCode.includes('VAN CHUYEN') ||
        upperNameCode.includes('VẬN TẢI') ||
        upperNameCode.includes('VAN TAI') ||
        upperNameCode.includes('NHỚT') ||
        upperNameCode.includes('NHOT') ||
        upperNameCode.includes('CASTROL') ||
        upperNameCode.includes('ĐIỆN') ||
        upperNameCode.includes('NƯỚC') ||
        upperNameCode.includes('THUÊ') ||
        upperNameCode.includes('PHẦN MỀM') ||
        upperNameCode.includes('1562');

      // Chỉ match theo tên hàng hóa (hoặc mã hàng chính xác), KHÔNG ghép Số HĐ/MST/giá
      let matchedFuel = { is_fuel: false, fuel_type: 'UNKNOWN', item_name: lineName };
      if (!isNonFuelServiceOrLube) {
        const byCode = lineCode ? matchFuelItem(lineCode, itemsCatalog, customCategories) : null;
        matchedFuel =
          byCode && byCode.is_fuel
            ? byCode
            : matchFuelItem(lineName, itemsCatalog, customCategories);
      }

      const isFuel = Boolean(!isNonFuelServiceOrLube && matchedFuel.is_fuel);
      const resolvedFuelType = isFuel ? matchedFuel.fuel_type : matchedFuel.fuel_type || 'UNKNOWN';

      const itemRecord = {
        index,
        name: lineName,
        item_name: lineName,
        code: lineCode,
        item_code: lineCode,
        unit: unitName,
        quantity: Math.abs(quantity),
        unitPrice: Math.abs(unitPrice),
        unit_price: Math.abs(unitPrice),
        preTaxAmount: isAdjustmentDecrease ? -Math.abs(preTaxAmount) : preTaxAmount,
        pre_tax_amount: isAdjustmentDecrease ? -Math.abs(preTaxAmount) : preTaxAmount,
        vatRateStr,
        vat_rate_str: vatRateStr,
        vatAmount: isAdjustmentDecrease ? -Math.abs(vatAmount) : vatAmount,
        vat_amount: isAdjustmentDecrease ? -Math.abs(vatAmount) : vatAmount,
        isFuel,
        is_fuel: isFuel,
        fuelCode: resolvedFuelType,
        fuel_code: resolvedFuelType,
        fuelLabel: matchedFuel.fuel_name || lineName,
        fuel_label: matchedFuel.fuel_name || lineName,
        fuel_type: resolvedFuelType,
        bvmtDirect: bvmtInLine,
        bvmt_direct: bvmtInLine,
      };

      if (isFuel) {
        fuelLines.push(itemRecord);
      } else {
        otherLines.push(itemRecord);
      }
    }
  });

  const totalSeparateBvmt = separateBvmtLines.reduce((sum, l) => sum + Number(l.amount || 0), 0);
  const headerBvmtTag =
    Number(getFirstPathText(doc, [['TToan', 'TThueBVMT'], ['TThueBVMT']]) || 0) ||
    Number(getFirstPathText(doc, [['TToan', 'TienBVMT'], ['TienBVMT']]) || 0) ||
    Number(getFirstPathText(doc, [['TToan', 'TBVMT'], ['TBVMT']]) || 0);
  const totalBvmtHeader = Math.max(inlineBvmtTotalD2, headerBvmtTag);
  const totalBvmtToAdd = totalSeparateBvmt > 0 ? totalSeparateBvmt : totalBvmtHeader;
  const totalDiscountToDeduct = separateDiscountLines.reduce((sum, l) => sum + Number(l.amount || 0), 0);

  // =========================================================================
  // 3. PHÂN BỔ BVMT & CHIẾT KHẤU VÀO CÁC DÒNG XĂNG DẦU (TK 1561)
  // =========================================================================
  const totalFuelLiters = fuelLines.reduce((sum, l) => sum + Number(l.quantity || 0), 0);
  const totalFuelPreTax = fuelLines.reduce((sum, l) => sum + Math.abs(Number(l.preTaxAmount || 0)), 0);

  let allocatedBvmtSum = 0;
  fuelLines.forEach((line, idx) => {
    let lineBvmt = 0;
    if (line.bvmtDirect > 0) {
      lineBvmt = line.bvmtDirect;
    } else if (totalBvmtToAdd > 0 && totalFuelLiters > 0) {
      if (idx === fuelLines.length - 1) {
        lineBvmt = totalBvmtToAdd - allocatedBvmtSum;
      } else {
        lineBvmt = Math.round((line.quantity / totalFuelLiters) * totalBvmtToAdd);
      }
    }
    allocatedBvmtSum += lineBvmt;
    line.allocatedBvmt = lineBvmt;
  });

  let allocatedDiscountSum = 0;
  fuelLines.forEach((line, idx) => {
    let lineDiscount = 0;
    if (totalDiscountToDeduct > 0 && totalFuelPreTax > 0) {
      if (idx === fuelLines.length - 1) {
        lineDiscount = totalDiscountToDeduct - allocatedDiscountSum;
      } else {
        lineDiscount = Math.round((Math.abs(line.preTaxAmount) / totalFuelPreTax) * totalDiscountToDeduct);
      }
    }
    allocatedDiscountSum += lineDiscount;
    line.allocatedDiscount = lineDiscount;

    if (isAdjustmentDecrease) {
      line.actualInventoryValue = -(Math.abs(line.preTaxAmount) + line.allocatedBvmt - line.allocatedDiscount);
    } else {
      line.actualInventoryValue = line.preTaxAmount + line.allocatedBvmt - line.allocatedDiscount;
    }
    line.actual_inventory_value = line.actualInventoryValue;
    line.actualUnitCost =
      line.quantity > 0 ? Math.round(Math.abs(line.actualInventoryValue) / line.quantity) : line.unitPrice;
    line.actual_unit_cost = line.actualUnitCost;
  });

  // =========================================================================
  // 4. ĐỐI CHIẾU TỔNG DÒNG HÀNG Σ(ThTien + TThue + BVMT − CK) ↔ TgTTTBSo / TgTTToan
  // =========================================================================
  const xmlTotalPreTax = Number(
    getFirstPathText(doc, [['TToan', 'TgTCThue'], ['TgTCThue']]) || 0
  );
  const xmlTotalVat = Number(
    getFirstPathText(doc, [['TToan', 'TgTThue'], ['TgTThue']]) || 0
  );
  const xmlRawTotalPay = Number(
    getFirstPathText(doc, [
      ['TToan', 'TgTTTBSo'],
      ['TToan', 'TgTTToan'],
      ['TToan', 'TgTTSo'],
      ['TgTTTBSo'],
      ['TgTTToan'],
      ['TgTTSo'],
    ]) || 0
  );

  // Cộng toàn bộ giá trị hàng + BVMT - CK
  const totalActualInventory1561 = fuelLines.reduce((sum, l) => sum + Number(l.actualInventoryValue || 0), 0);
  const totalOtherPreTax = otherLines.reduce((sum, l) => sum + Number(l.preTaxAmount || 0), 0);
  const calculatedPreTaxTotal =
    totalActualInventory1561 +
    totalOtherPreTax +
    (fuelLines.length === 0 ? totalBvmtToAdd - totalDiscountToDeduct : 0);

  const fuelVatTotal = fuelLines.reduce((sum, l) => sum + Number(l.vatAmount || 0), 0);
  const otherVatTotal = otherLines.reduce((sum, l) => sum + Number(l.vatAmount || 0), 0);
  const bvmtVatTotal = separateBvmtLines.reduce((sum, l) => sum + Number(l.vatAmount || 0), 0);
  const discountVatTotal = separateDiscountLines.reduce((sum, l) => sum + Number(l.vatAmount || 0), 0);
  const linesVatTotal = fuelVatTotal + otherVatTotal + bvmtVatTotal - discountVatTotal;

  const signedXmlTotalVat = xmlTotalVat > 0 && isAdjustmentDecrease ? -Math.abs(xmlTotalVat) : xmlTotalVat;
  const effectiveVatTotal = hasAnyLineVatTag ? linesVatTotal : signedXmlTotalVat;
  const calculatedTotal331 = calculatedPreTaxTotal + effectiveVatTotal;

  const expectedHeaderPayment =
    xmlRawTotalPay !== 0
      ? isAdjustmentDecrease
        ? -Math.abs(xmlRawTotalPay)
        : xmlRawTotalPay
      : xmlTotalPreTax + signedXmlTotalVat;

  const hasHeaderTotalToCompare = xmlRawTotalPay !== 0 || xmlTotalPreTax !== 0;
  const balanceDiff = hasHeaderTotalToCompare
    ? Math.abs(calculatedTotal331 - expectedHeaderPayment)
    : 0;
  const vatDiff =
    hasAnyLineVatTag && xmlTotalVat > 0 ? Math.abs(linesVatTotal - signedXmlTotalVat) : 0;

  // Sai số > 1đ -> từ chối nhập
  const isEquationBalanced = balanceDiff <= 1 && vatDiff <= 1;

  const effectivePreTaxTotal =
    calculatedPreTaxTotal !== 0
      ? calculatedPreTaxTotal
      : isAdjustmentDecrease
      ? -Math.abs(xmlTotalPreTax)
      : xmlTotalPreTax;

  const allLines = [...fuelLines, ...otherLines];
  const totalQty = totalFuelLiters || allLines.reduce((sum, l) => sum + Number(l.quantity || 0), 0);

  const validationErrors = [];
  if (!isEquationBalanced) {
    validationErrors.push(
      `Sai lệch tổng cộng hóa đơn XML: Tổng chi tiết dòng (${calculatedTotal331.toLocaleString(
        'vi-VN'
      )} ₫) ≠ Tổng thanh toán hóa đơn (${expectedHeaderPayment.toLocaleString(
        'vi-VN'
      )} ₫), lệch ${Math.max(balanceDiff, vatDiff).toLocaleString('vi-VN')} ₫ (> 1 ₫).`
    );
  }

  const isValid = validationErrors.length === 0;
  const finalTotalPayment =
    expectedHeaderPayment !== 0 ? expectedHeaderPayment : calculatedTotal331;

  return {
    success: isValid,
    valid: isValid,
    errorCode: isValid ? null : 'XML_TOTAL_MISMATCH',
    validationError: isValid ? null : validationErrors.join(' | '),
    error: isValid ? null : validationErrors.join(' | '),
    fileName,
    serial,
    invoiceNo,
    invoiceDate,
    sellerName,
    sellerTaxCode,
    sellerTaxValid,
    supplierExistsInCatalog,
    isNewSupplierWarning,
    sellerAddress,
    tchatHDon,
    isCancelledOrReplaced,
    isAdjustmentDecrease,
    isFuelInvoice: fuelLines.length > 0,
    totalBvmt: totalBvmtToAdd,
    totalDiscount: totalDiscountToDeduct,
    totalFuelLiters,
    totalQuantity: totalQty,
    totalPreTax: effectivePreTaxTotal,
    totalVat: effectiveVatTotal,
    totalPayment: finalTotalPayment,
    totalInventoryCost1561: totalActualInventory1561,
    totalOtherPreTax,
    buyerName,
    buyerTaxCode,
    buyerAddress,
    vatAmount1331: effectiveVatTotal,
    totalPayable331: finalTotalPayment,
    calculatedTotal331,
    xmlTotalPayment: expectedHeaderPayment,
    isEquationBalanced,
    balanceDiff,
    vatDiff,
    fuelLines,
    otherLines,
    lines: allLines,
    separateBvmtLines,
    separateDiscountLines,

    invoice_serial: serial,
    invoice_no: invoiceNo,
    invoice_date: invoiceDate,
    seller_name: sellerName,
    seller_tax_code: sellerTaxCode,
    seller_address: sellerAddress,
    is_adjustment_decrease: isAdjustmentDecrease,
    is_fuel: fuelLines.length > 0,
    total_bvmt: totalBvmtToAdd,
    total_discount: totalDiscountToDeduct,
    total_fuel_liters: totalFuelLiters,
    total_quantity: totalQty,
    pre_tax_inventory_1561: totalActualInventory1561,
    vat_amount_1331: effectiveVatTotal,
    total_payable_331: finalTotalPayment,
  };
}

/**
 * Chuẩn hóa file XML Hóa đơn Điện tử (NĐ123/TT78) sang payload khớp 100% bảng public.gdt_invoices
 * & RPC upsert_gdt_invoices_batch_rpc. Tận dụng nguyên vẹn bộ kiểm toán dòng hàng của parseSupplierFuelXmlInvoice.
 */
export function parseGdtXmlToRecord(xmlText = '', fileName = '', options = {}) {
  const parsed = parseSupplierFuelXmlInvoice(xmlText, fileName, options);
  const { direction = 'INBOUND' } = options || {};

  const sanitizedXmlText = String(xmlText || '')
    .replace(/^\uFEFF/, '')
    .replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');

  let doc;
  if (typeof globalThis !== 'undefined' && globalThis.DOMParser) {
    doc = new globalThis.DOMParser().parseFromString(sanitizedXmlText, 'text/xml');
  } else if (typeof window !== 'undefined' && window.DOMParser) {
    doc = new window.DOMParser().parseFromString(sanitizedXmlText, 'text/xml');
  } else {
    doc = createLightXmlDoc(sanitizedXmlText);
  }

  const invoiceForm =
    getFirstPathText(doc, [['TTChung', 'KHMSHDon'], ['KHMSHDon']]) || '1';
  const lookupCode =
    getFirstPathText(doc, [
      ['MCCQT'],
      ['DLHDon', 'TTKhac', 'TTin', 'DLieu'],
      ['MaTraCuu'],
    ]) || null;

  // Map trạng thái hóa đơn từ TCHDon / TTHDon trong XML sang chuẩn 6 trạng thái TCT
  const rawTthdon = getFirstPathText(doc, [['TTChung', 'TTHDon'], ['TTHDon']]) || '';
  const rawTchat = String(parsed.tchatHDon || '1').trim();
  let tctStatus = 'ORIGINAL';
  let tctStatusRaw = rawTthdon || rawTchat || '1';
  if (rawTthdon === '6' || rawTthdon.toUpperCase() === 'CANCELLED' || rawTchat === '4') {
    tctStatus = 'CANCELLED';
  } else if (rawTthdon === '4' || rawTthdon.toUpperCase() === 'REPLACED') {
    tctStatus = 'REPLACED';
  } else if (rawTthdon === '2' || rawTchat === '3') {
    tctStatus = 'REPLACEMENT';
  } else if (rawTthdon === '3' || rawTchat === '2') {
    tctStatus = 'ADJUSTMENT';
  } else if (rawTthdon === '5') {
    tctStatus = 'ADJUSTED';
  }

  const envTaxAmount = Math.round(Number(parsed.totalBvmt || 0));
  const totalTax = Math.round(Number(parsed.totalVat || 0));
  const totalAmount = Math.round(Number(parsed.totalPayment || 0));
  // Tách phần tiền hàng chưa gồm BVMT để khi post_purchase_from_gdt_rpc cộng (subtotal + env_tax) không bị cộng đúp
  const totalBeforeTax = Math.round(Number(parsed.totalPreTax || 0) - envTaxAmount);

  const normalizedItems = (parsed.lines || []).map((l, idx) => ({
    line_no: idx + 1,
    name: l.name || l.lineName || '',
    code: l.code || l.item_code || '',
    matched_item_code: l.item_code || null,
    unit: l.unit || 'Lít',
    quantity: Number(l.quantity || 0),
    unit_price: Number(l.unitPrice || 0),
    pre_tax_amount: Number(l.preTaxAmount || 0),
    allocated_bvmt: Number(l.allocatedBvmt || 0),
    vat_rate: l.vatRate || '',
    vat_amount: Number(l.vatAmount || 0),
    actual_inventory_value: Number(l.actualInventoryValue || l.preTaxAmount || 0),
  }));

  return {
    ...parsed,
    invoiceForm,
    lookupCode,
    tctStatus,
    tctStatusRaw,
    gdtRecord: {
      direction: direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND',
      source_type: 'XML_UPLOAD',
      is_pos_sco: false,
      seller_tax_code: String(parsed.sellerTaxCode || '').trim(),
      seller_name: String(parsed.sellerName || '').trim(),
      buyer_tax_code: String(parsed.buyerTaxCode || '').trim() || null,
      buyer_name: String(parsed.buyerName || '').trim() || null,
      invoice_form: invoiceForm,
      invoice_series: String(parsed.serial || '').trim().toUpperCase(),
      invoice_no: String(parsed.invoiceNo || '').trim(),
      invoice_date: parsed.invoiceDate,
      lookup_code: lookupCode,
      tct_status: tctStatus,
      tct_status_raw: tctStatusRaw,
      total_before_tax: totalBeforeTax,
      env_tax_amount: envTaxAmount,
      total_tax: totalTax,
      total_amount: totalAmount,
      vat_group: 1,
      is_cit_deductible: true,
      items: normalizedItems,
    },
  };
}

export default {
  parseSupplierFuelXmlInvoice,
  parseGdtXmlToRecord,
  isBvmtLine,
  isDiscountLine,
  isValidTaxCodeFormat,
};
