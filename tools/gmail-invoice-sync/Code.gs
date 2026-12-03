/**
 * ============================================================================
 * HÀ SƠN PETRO ERP — GOOGLE APPS SCRIPT HÚT HÓA ĐƠN GỐC (XML + PDF) TỪ GMAIL
 * ============================================================================
 * LỌC CỨNG 3 CỬA NGAY TRONG GMAIL (BẢO VỆ TUYỆT ĐỐI THƯ CÁ NHÂN & SAO KÊ):
 *   Cửa 1: Chỉ xét thư có đính kèm .xml hoặc .zip (chứa .xml).
 *          -> MỌI sao kê ngân hàng, sao kê cá nhân, phiếu xuất kho, PDF lẻ, Excel
 *             BỊ BỎ QUA 100%, KHÔNG ĐỌC NỘI DUNG, KHÔNG GỬI RA NGOÀI.
 *   Cửa 2: Kiểm tra file .xml bắt buộc chứa thẻ <HDon và <DLHDon> chuẩn NĐ 123/2020.
 *   Cửa 3: Kiểm tra MST công ty (VD: 0317729257) phải xuất hiện trong <NMua> hoặc <NBan>.
 *          -> Loại sạch 100% hóa đơn cá nhân hoặc hóa đơn công ty khác.
 *
 * CHỈ GỬI ĐI: đúng cặp file .xml hóa đơn + .pdf đi kèm trong cùng email hóa đơn đó.
 * KHÔNG BAO GIỜ gửi nội dung chữ email hay file đính kèm ngoài hóa đơn.
 */

const CONFIG = {
  // 1. Đường dẫn Edge Function `invoice-email-ingest` của dự án Supabase
  ERP_INGEST_URL: 'https://xclgzbrnsspsxfvgcizd.supabase.co/functions/v1/invoice-email-ingest',

  // 2. Khóa bí mật khớp chính xác với Secret `INVOICE_INGEST_SECRET` trên Supabase Dashboard
  INGEST_SECRET: 'THAY_BANG_CHUOI_BI_MAT_IT_NHAT_32_KY_TU',

  // 3. Mã số thuế pháp nhân Hà Sơn Petro (khóa cứng chống lọt hóa đơn cá nhân)
  COMPANY_TAX_CODE: '0317729257',

  // 4. Tùy chọn: nếu muốn CHỈ quét 1 nhãn Gmail riêng (VD: 'HoaDon_HSP'), điền tên nhãn vào đây.
  //    Để chuỗi rỗng '' để tự động lọc theo 3 cửa cứng trên toàn bộ hộp thư đến.
  ONLY_SCAN_GMAIL_LABEL: '',

  // 5. Nhãn Gmail đánh dấu thư đã đồng bộ xong để không quét lại
  SYNCED_LABEL_NAME: 'ERP_DaDongBo',

  // 6. Số ngày gần nhất cần quét mỗi lượt
  LOOKBACK_DAYS: 30,

  // 7. Số hội thoại tối đa xử lý mỗi lượt chạy (tránh quá hạn mức 6 phút của Google)
  MAX_THREADS_PER_RUN: 25,
};

/**
 * Chạy 1 lần duy nhất để cài đặt lịch tự động chạy ngầm mỗi 10 phút 24/7 trên máy chủ Google.
 */
function caiDatTuDongMoi10Phut() {
  const existing = ScriptApp.getProjectTriggers();
  for (const t of existing) {
    if (t.getHandlerFunction() === 'dongBoHoaDonTuGmail') {
      ScriptApp.deleteTrigger(t);
    }
  }
  ScriptApp.newTrigger('dongBoHoaDonTuGmail')
    .timeBased()
    .everyMinutes(10)
    .create();
  Logger.log('Đã bật lịch tự động hút hóa đơn XML+PDF mỗi 10 phút!');
}

/**
 * Hàm chính quét Gmail theo 3 cửa lọc cứng và đẩy cặp XML + PDF gốc sang ERP.
 */
function dongBoHoaDonTuGmail() {
  if (!CONFIG.INGEST_SECRET || CONFIG.INGEST_SECRET.indexOf('THAY_BANG_') === 0) {
    throw new Error('Vui lòng điền CONFIG.INGEST_SECRET khớp với Supabase Secret INVOICE_INGEST_SECRET.');
  }

  const syncedLabel = getOrCreateLabel_(CONFIG.SYNCED_LABEL_NAME);
  const queryParts = [
    'has:attachment',
    `-label:${CONFIG.SYNCED_LABEL_NAME}`,
    `newer_than:${CONFIG.LOOKBACK_DAYS}d`,
    '(filename:xml OR filename:zip)',
  ];
  if (CONFIG.ONLY_SCAN_GMAIL_LABEL) {
    queryParts.push(`label:${CONFIG.ONLY_SCAN_GMAIL_LABEL}`);
  }

  const query = queryParts.join(' ');
  const threads = GmailApp.search(query, 0, CONFIG.MAX_THREADS_PER_RUN);
  Logger.log(`[HSP-ERP] Tìm thấy ${threads.length} hội thoại có đính kèm xml/zip cần kiểm tra.`);

  let sentCount = 0;
  let skippedCount = 0;

  for (const thread of threads) {
    let threadHadInvoice = false;
    let threadHadError = false;

    const messages = thread.getMessages();
    for (const msg of messages) {
      const attachments = msg.getAttachments({ includeInlineImages: false });
      const extracted = extractInvoicePairsFromAttachments_(attachments);

      if (extracted.length === 0) {
        continue;
      }

      for (const pair of extracted) {
        // CỬA 2 & CỬA 3: Kiểm tra chuẩn <HDon>/<DLHDon> + đúng MST công ty ngay trên Gmail
        if (!isValidCompanyInvoiceXml_(pair.xmlText, CONFIG.COMPANY_TAX_CODE)) {
          skippedCount += 1;
          continue;
        }

        threadHadInvoice = true;
        const ok = pushInvoiceToErp_({
          xmlText: pair.xmlText,
          xmlFileName: pair.xmlFileName,
          pdfBase64: pair.pdfBytes ? Utilities.base64Encode(pair.pdfBytes) : null,
          pdfFileName: pair.pdfFileName || null,
          companyTaxCode: CONFIG.COMPANY_TAX_CODE,
          receivedAt: msg.getDate().toISOString(),
        });

        if (ok) {
          sentCount += 1;
        } else {
          threadHadError = true;
        }
      }
    }

    // Chỉ gắn nhãn ERP_DaDongBo nếu không bị lỗi mạng/server tạm thời
    if (threadHadInvoice && !threadHadError) {
      thread.addLabel(syncedLabel);
    }
  }

  Logger.log(`[HSP-ERP] Hoàn tất lượt quét: Đã đẩy ${sentCount} hóa đơn hợp lệ | Bỏ qua ${skippedCount} tệp không phải HĐ công ty.`);
}

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function getStem_(fileName) {
  const leaf = String(fileName || '').split(/[\\/]/).pop() || '';
  return leaf.replace(/\.[^.]+$/, '').trim().toLowerCase();
}

function isPdfBytes_(bytes) {
  return (
    bytes &&
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d    // -
  );
}

/**
 * CỬA 1: Chỉ trích xuất file .xml (hoặc .xml trong .zip) và ghép cặp .pdf cùng email hóa đơn.
 * Mọi file PDF/Excel/Word đứng riêng (sao kê, phiếu xuất kho...) bị bỏ qua 100%.
 */
function extractInvoicePairsFromAttachments_(attachments) {
  const xmlList = [];
  const pdfMap = {};
  let singlePdf = null;
  let pdfCount = 0;

  for (const att of attachments) {
    const name = String(att.getName() || '').trim();
    const lower = name.toLowerCase();

    if (lower.endsWith('.zip')) {
      try {
        const unzipped = Utilities.unzip(att.copyBlob());
        const zipXmls = [];
        const zipPdfs = {};
        let singleZipPdf = null;
        let zipPdfCount = 0;

        for (const blob of unzipped) {
          const entryName = String(blob.getName() || '');
          const lowerEntry = entryName.toLowerCase();
          if (entryName.indexOf('__MACOSX/') !== -1) continue;

          if (lowerEntry.endsWith('.xml')) {
            zipXmls.push({
              xmlFileName: `${name}::${entryName}`,
              stem: getStem_(entryName),
              xmlText: blob.getDataAsString('UTF-8'),
            });
          } else if (lowerEntry.endsWith('.pdf')) {
            const bytes = blob.getBytes();
            if (isPdfBytes_(bytes) && bytes.length <= 5 * 1024 * 1024) {
              const pObj = { pdfFileName: `${name}::${entryName}`, pdfBytes: bytes };
              zipPdfs[getStem_(entryName)] = pObj;
              zipPdfCount += 1;
              singleZipPdf = zipPdfCount === 1 ? pObj : null;
            }
          }
        }

        for (const x of zipXmls) {
          const matchedPdf = zipPdfs[x.stem] || (zipXmls.length === 1 ? singleZipPdf : null);
          xmlList.push({
            xmlFileName: x.xmlFileName,
            stem: x.stem,
            xmlText: x.xmlText,
            pdfBytes: matchedPdf ? matchedPdf.pdfBytes : null,
            pdfFileName: matchedPdf ? matchedPdf.pdfFileName : null,
          });
        }
      } catch (zipErr) {
        Logger.log(`[HSP-ERP] Bỏ qua file ZIP lỗi (${name}): ${zipErr.message}`);
      }
    } else if (lower.endsWith('.xml')) {
      xmlList.push({
        xmlFileName: name,
        stem: getStem_(name),
        xmlText: att.getDataAsString('UTF-8'),
        pdfBytes: null,
        pdfFileName: null,
      });
    } else if (lower.endsWith('.pdf')) {
      const bytes = att.getBytes();
      if (isPdfBytes_(bytes) && bytes.length <= 5 * 1024 * 1024) {
        const pObj = { pdfFileName: name, pdfBytes: bytes };
        pdfMap[getStem_(name)] = pObj;
        pdfCount += 1;
        singlePdf = pdfCount === 1 ? pObj : null;
      }
    }
  }

  // Nếu email không có XML nào -> trả rỗng ngay (bỏ qua toàn bộ PDF sao kê / phiếu xuất kho!)
  if (xmlList.length === 0) {
    return [];
  }

  for (const item of xmlList) {
    if (!item.pdfBytes) {
      const matched = pdfMap[item.stem] || (xmlList.length === 1 ? singlePdf : null);
      if (matched) {
        item.pdfBytes = matched.pdfBytes;
        item.pdfFileName = matched.pdfFileName;
      }
    }
  }

  return xmlList;
}

/**
 * CỬA 2 & CỬA 3: Bắt buộc chuẩn XML NĐ 123 (<HDon> + <DLHDon>) VÀ khớp MST công ty.
 */
function isValidCompanyInvoiceXml_(xmlText, companyTaxCode) {
  if (!xmlText || xmlText.length < 100) return false;
  if (!/<HDon[\s>]/i.test(xmlText) || !/<DLHDon[\s>]/i.test(xmlText)) {
    return false;
  }

  const cleanMst = String(companyTaxCode || '').trim();
  if (!cleanMst) return false;

  const nMuaMatch = xmlText.match(/<NMua(?:\s[^>]*)?>([\s\S]*?)<\/NMua>/i);
  const nBanMatch = xmlText.match(/<NBan(?:\s[^>]*)?>([\s\S]*?)<\/NBan>/i);

  const mstTagRe = new RegExp(`<MST>\\s*${cleanMst}\\s*<\\/MST>`, 'i');
  const matchBuyer = nMuaMatch && mstTagRe.test(nMuaMatch[1]);
  const matchSeller = nBanMatch && mstTagRe.test(nBanMatch[1]);

  return Boolean(matchBuyer || matchSeller);
}

function pushInvoiceToErp_(payload) {
  const res = UrlFetchApp.fetch(CONFIG.ERP_INGEST_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'X-Ingest-Secret': CONFIG.INGEST_SECRET,
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });

  const code = res.getResponseCode();
  if (code >= 200 && code < 300) {
    Logger.log(`[HSP-ERP] OK (${code}): ${payload.xmlFileName} | PDF=${Boolean(payload.pdfBase64)}`);
    return true;
  }

  Logger.log(`[HSP-ERP] Lỗi (${code}) với ${payload.xmlFileName}: ${res.getContentText().slice(0, 200)}`);
  // 422 là từ chối nghiệp vụ (không khớp MST / XML không hợp lệ) -> không cần retry vô hạn
  return code === 422;
}
