// Supabase Edge Function: invoice-email-ingest
// Nhận hóa đơn điện tử gốc (.xml + .pdf) từ Google Apps Script (Gmail tự động)
//
// Bảo mật & Lọc cứng 2 tầng (ARCHITECTURE_RULES.md):
// 1. Xác thực header X-Ingest-Secret (constant-time) khớp INVOICE_INGEST_SECRET.
// 2. Lọc cứng trên server: chỉ chấp nhận XML Hóa đơn NĐ123 (<HDon> + <DLHDon>)
//    và BẮT BUỘC MST Người mua hoặc Người bán khớp đúng MST công ty trong public.companies.
// 3. Lưu XML + PDF gốc vào Private Bucket `erp-attachments/<company_id>/gdt-invoices/...`
//    (tuyệt đối KHÔNG lưu Base64 vào PostgreSQL). Tự rollback Storage nếu DB lỗi.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const PRIVATE_BUCKET = "erp-attachments";
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

function jsonResp(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length || ab.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function decodeXmlEntities(str = ""): string {
  return String(str)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractFirstBlock(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = xml.match(re);
  return m ? m[1] : "";
}

function extractAllBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "gi");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push(m[1]);
  }
  return out;
}

function extractTagText(block: string, tag: string): string {
  const inner = extractFirstBlock(block, tag);
  if (!inner) return "";
  return decodeXmlEntities(inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function parseNumberSafe(raw: string): number {
  const cleaned = String(raw || "").trim().replace(/,/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function normalizeTaxCode(raw: string): string {
  return String(raw || "").trim().replace(/\s+/g, "");
}

function parseNd123Xml(xmlText: string) {
  const dlhdon = extractFirstBlock(xmlText, "DLHDon");
  if (!/<HDon[\s>]/i.test(xmlText) || !dlhdon) {
    throw new Error("NOT_ND123_INVOICE_XML: Tệp XML không đúng cấu trúc Hóa đơn Điện tử NĐ123 (<HDon>/<DLHDon>).");
  }

  const ttChung = extractFirstBlock(dlhdon, "TTChung");
  const ndHdon = extractFirstBlock(dlhdon, "NDHDon");
  const nBan = extractFirstBlock(ndHdon, "NBan");
  const nMua = extractFirstBlock(ndHdon, "NMua");
  const tToan = extractFirstBlock(ndHdon, "TToan");
  const dshhdvu = extractFirstBlock(ndHdon, "DSHHDVu");

  const invoiceForm = extractTagText(ttChung, "KHMSHDon") || "1";
  const rawSeries = extractTagText(ttChung, "KHHDon").toUpperCase();
  const invoiceSeries =
    /^[1-6]$/.test(invoiceForm) && /^[CK]\d{2}[A-Z0-9]{2,4}$/.test(rawSeries)
      ? `${invoiceForm}${rawSeries}`
      : rawSeries;
  const invoiceNo = extractTagText(ttChung, "SHDon");
  const rawDate = extractTagText(ttChung, "NLap");
  const dateMatch = rawDate.match(/^(\d{4}-\d{2}-\d{2})/);
  const invoiceDate = dateMatch
    ? dateMatch[1]
    : new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

  const lookupCode =
    extractTagText(xmlText, "MCCQT") ||
    extractTagText(ttChung, "MCCQT") ||
    extractTagText(ttChung, "MaTraCuu") ||
    null;

  const sellerTaxCode = normalizeTaxCode(extractTagText(nBan, "MST"));
  const sellerName = extractTagText(nBan, "Ten") || `NCC ${sellerTaxCode}`;
  const buyerTaxCode = normalizeTaxCode(extractTagText(nMua, "MST"));
  const buyerName = extractTagText(nMua, "Ten") || extractTagText(nMua, "HVTNMHang") || "";

  if (!sellerTaxCode || !invoiceSeries || !invoiceNo) {
    throw new Error("MISSING_INVOICE_KEYS: Thiếu MST người bán, Ký hiệu hoặc Số hóa đơn trong XML.");
  }

  // Bóc chi tiết dòng hàng <HHDVu>
  const itemBlocks = extractAllBlocks(dshhdvu, "HHDVu");
  let envTaxFromLines = 0;
  const items = itemBlocks.map((blk, idx) => {
    const name = extractTagText(blk, "THHDVu") || "Hàng hóa / Dịch vụ";
    const code = extractTagText(blk, "MHHDVu");
    const unit = extractTagText(blk, "DVTinh");
    const quantity = parseNumberSafe(extractTagText(blk, "SLuong"));
    const unitPrice = parseNumberSafe(extractTagText(blk, "DGia"));
    const preTax = parseNumberSafe(extractTagText(blk, "ThTien"));
    const vatRate = extractTagText(blk, "TSuat");
    const vatAmt = parseNumberSafe(extractTagText(blk, "TThue"));
    const tchat = extractTagText(blk, "TChat") || "1";

    const upperName = `${name} ${code}`.toUpperCase();
    if (
      upperName.includes("BVMT") ||
      upperName.includes("BẢO VỆ MÔI TRƯỜNG") ||
      upperName.includes("BAO VE MOI TRUONG")
    ) {
      envTaxFromLines += preTax;
    }

    return {
      line_no: Number(extractTagText(blk, "STT") || idx + 1),
      name,
      code,
      unit,
      quantity,
      unit_price: unitPrice,
      pre_tax_amount: preTax,
      vat_rate: vatRate,
      vat_amount: vatAmt,
      tchat,
    };
  });

  // Kiểm tra phí BVMT trong <TToan>/<DSLPhi>/<LPhi>
  let envTaxFromFees = 0;
  for (const feeBlk of extractAllBlocks(tToan, "LPhi")) {
    const feeName = extractTagText(feeBlk, "TLPhi").toUpperCase();
    const feeAmt = parseNumberSafe(extractTagText(feeBlk, "TPhi"));
    if (
      feeAmt > 0 &&
      (feeName.includes("BVMT") ||
        feeName.includes("MÔI TRƯỜNG") ||
        feeName.includes("MOI TRUONG"))
    ) {
      envTaxFromFees += feeAmt;
    }
  }

  const totalBeforeTax = parseNumberSafe(extractTagText(tToan, "TgTCThue"));
  const totalTax = parseNumberSafe(extractTagText(tToan, "TgTThue"));
  const totalAmount =
    parseNumberSafe(extractTagText(tToan, "TgTTTBSo")) ||
    Math.round((totalBeforeTax + totalTax + envTaxFromFees) * 100) / 100;
  const envTaxAmount = Math.round((envTaxFromFees > 0 ? envTaxFromFees : envTaxFromLines) * 100) / 100;

  // Nhận diện trạng thái điều chỉnh / thay thế từ TTChung/TTHDLQuan nếu có
  const tthdlquan = extractFirstBlock(ttChung, "TTHDLQuan");
  const tchdon = extractTagText(tthdlquan, "TCHDon");
  const tctStatus =
    tchdon === "1" ? "REPLACEMENT" : tchdon === "2" ? "ADJUSTMENT" : "ORIGINAL";
  const tctStatusRaw = tchdon === "1" ? "2" : tchdon === "2" ? "3" : "1";

  return {
    invoiceForm,
    invoiceSeries,
    invoiceNo,
    invoiceDate,
    lookupCode,
    sellerTaxCode,
    sellerName,
    buyerTaxCode,
    buyerName,
    items,
    totalBeforeTax,
    envTaxAmount,
    totalTax,
    totalAmount,
    tctStatus,
    tctStatusRaw,
    isPosSco: /M\d{2}/i.test(invoiceSeries) || invoiceSeries.includes("M"),
  };
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = String(b64 || "").replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isPdfMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResp({ ok: false, error: "Method Not Allowed. Chỉ hỗ trợ POST." }, 405);
  }

  // 1. Xác thực X-Ingest-Secret bắt buộc
  const expectedSecret = (Deno.env.get("INVOICE_INGEST_SECRET") || "").trim();
  if (!expectedSecret || expectedSecret.length < 16) {
    return jsonResp(
      { ok: false, error: "MISCONFIGURED: Chưa đặt INVOICE_INGEST_SECRET (>= 16 ký tự) trên Supabase Secrets." },
      503
    );
  }

  const providedSecret = (req.headers.get("x-ingest-secret") || "").trim();
  if (!constantTimeEqual(providedSecret, expectedSecret)) {
    return jsonResp({ ok: false, error: "UNAUTHORIZED: X-Ingest-Secret không hợp lệ." }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResp({ ok: false, error: "Thiếu cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY." }, 500);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResp({ ok: false, error: "Payload JSON không hợp lệ." }, 400);
  }

  const xmlText = String(body.xmlText || "");
  if (!xmlText.trim()) {
    return jsonResp({ ok: false, error: "Thiếu xmlText hóa đơn điện tử." }, 400);
  }

  const xmlBytes = new TextEncoder().encode(xmlText);
  if (xmlBytes.byteLength > MAX_FILE_BYTES) {
    return jsonResp({ ok: false, error: "Tệp XML vượt quá giới hạn tối đa 5 MB." }, 413);
  }

  // 2. Lớp lọc 2: Parse & kiểm tra chuẩn XML NĐ 123/2020
  let parsed;
  try {
    parsed = parseNd123Xml(xmlText);
  } catch (err) {
    return jsonResp(
      { ok: false, errorCode: "INVALID_XML", error: err instanceof Error ? err.message : "XML không hợp lệ." },
      422
    );
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 3. Tra cứu đúng Pháp nhân (company_id + MST) và khóa chặt MST
  const envCompanyId = (Deno.env.get("INVOICE_INGEST_COMPANY_ID") || "").trim();
  const envTaxCode = normalizeTaxCode(
    Deno.env.get("INVOICE_INGEST_TAX_CODE") || String(body.companyTaxCode || "")
  );

  let companyRow: { id: string; tax_code?: string | null; name?: string | null } | null = null;
  if (envCompanyId) {
    const { data } = await admin
      .from("companies")
      .select("id, tax_code, name")
      .eq("id", envCompanyId)
      .maybeSingle();
    companyRow = data;
  } else if (envTaxCode) {
    const { data } = await admin
      .from("companies")
      .select("id, tax_code, name")
      .eq("tax_code", envTaxCode)
      .maybeSingle();
    companyRow = data;

    // Fallback: tìm qua system_configs.company_tax_code nếu companies.tax_code để trống
    if (!companyRow) {
      const { data: cfg } = await admin
        .from("system_configs")
        .select("company_id, company_tax_code, company_name")
        .eq("company_tax_code", envTaxCode)
        .maybeSingle();
      if (cfg?.company_id) {
        companyRow = {
          id: cfg.company_id,
          tax_code: cfg.company_tax_code,
          name: cfg.company_name,
        };
      }
    }
  }

  if (!companyRow?.id) {
    return jsonResp(
      {
        ok: false,
        errorCode: "COMPANY_NOT_FOUND",
        error: "Không tìm thấy pháp nhân công ty khớp INVOICE_INGEST_COMPANY_ID / companyTaxCode.",
      },
      422
    );
  }

  const companyTaxCode = normalizeTaxCode(companyRow.tax_code || envTaxCode);
  if (!companyTaxCode) {
    return jsonResp(
      { ok: false, errorCode: "COMPANY_TAX_CODE_MISSING", error: "Chưa cấu hình MST cho pháp nhân công ty." },
      422
    );
  }

  // Xác định chiều hóa đơn và TỪ CHỐI TUYỆT ĐỐI nếu không khớp MST công ty (loại hóa đơn cá nhân / công ty khác)
  let direction: "INBOUND" | "OUTBOUND";
  if (parsed.buyerTaxCode === companyTaxCode) {
    direction = "INBOUND";
  } else if (parsed.sellerTaxCode === companyTaxCode) {
    direction = "OUTBOUND";
  } else {
    return jsonResp(
      {
        ok: false,
        errorCode: "MST_MISMATCH",
        error: `Từ chối nhập: cả MST người mua (${parsed.buyerTaxCode || "trống"}) lẫn người bán (${parsed.sellerTaxCode}) đều không khớp MST công ty (${companyTaxCode}).`,
      },
      422
    );
  }

  // 4. Upload XML gốc (và PDF gốc nếu có) lên Private Bucket `erp-attachments`
  const yyyyMm = parsed.invoiceDate.slice(0, 7);
  const fileUuid = crypto.randomUUID();
  const baseFolder = `${companyRow.id}/gdt-invoices/${direction.toLowerCase()}/${yyyyMm}`;
  const xmlPath = `${baseFolder}/${fileUuid}.xml`;
  const uploadedPaths: string[] = [];

  const { error: xmlUpErr } = await admin.storage
    .from(PRIVATE_BUCKET)
    .upload(xmlPath, xmlBytes, {
      contentType: "application/xml",
      cacheControl: "3600",
      upsert: false,
    });

  if (xmlUpErr) {
    return jsonResp({ ok: false, error: `Lỗi lưu XML lên Storage: ${xmlUpErr.message}` }, 500);
  }
  uploadedPaths.push(xmlPath);

  let pdfPath: string | null = null;
  if (typeof body.pdfBase64 === "string" && body.pdfBase64.trim().length > 20) {
    try {
      const pdfBytes = decodeBase64ToBytes(body.pdfBase64);
      if (pdfBytes.byteLength <= MAX_FILE_BYTES && isPdfMagicBytes(pdfBytes)) {
        const candidatePdfPath = `${baseFolder}/${fileUuid}.pdf`;
        const { error: pdfUpErr } = await admin.storage
          .from(PRIVATE_BUCKET)
          .upload(candidatePdfPath, pdfBytes, {
            contentType: "application/pdf",
            cacheControl: "3600",
            upsert: false,
          });
        if (!pdfUpErr) {
          pdfPath = candidatePdfPath;
          uploadedPaths.push(candidatePdfPath);
        }
      }
    } catch {
      // Bỏ qua PDF lỗi, vẫn giữ XML hợp pháp
    }
  }

  const cleanupStorage = async () => {
    if (uploadedPaths.length > 0) {
      await admin.storage.from(PRIVATE_BUCKET).remove(uploadedPaths).catch(() => {});
    }
  };

  // 5. Upsert nguyên tử vào public.gdt_invoices theo khóa tự nhiên
  const ingestMeta = {
    ingest_channel: "GMAIL_APPS_SCRIPT",
    xml_file_name: String(body.xmlFileName || "").slice(0, 180),
    pdf_file_name: pdfPath ? String(body.pdfFileName || "").slice(0, 180) : null,
    received_at: String(body.receivedAt || new Date().toISOString()),
    ingested_at: new Date().toISOString(),
  };

  const { data: existing, error: findErr } = await admin
    .from("gdt_invoices")
    .select("id, accounting_status, xml_storage_path, pdf_storage_path, items, raw_payload, version")
    .eq("company_id", companyRow.id)
    .eq("direction", direction)
    .eq("seller_tax_code", parsed.sellerTaxCode)
    .eq("invoice_series", parsed.invoiceSeries)
    .eq("invoice_no", parsed.invoiceNo)
    .maybeSingle();

  if (findErr) {
    await cleanupStorage();
    return jsonResp({ ok: false, error: `Lỗi tra cứu hóa đơn hiện có: ${findErr.message}` }, 500);
  }

  let savedId = "";
  let action: "inserted" | "updated" = "inserted";

  if (existing?.id) {
    action = "updated";
    const mergedRaw = {
      ...(existing.raw_payload && typeof existing.raw_payload === "object" ? existing.raw_payload : {}),
      ...ingestMeta,
    };
    const shouldRefreshItems =
      existing.accounting_status === "UNPOSTED" &&
      (!Array.isArray(existing.items) || existing.items.length === 0) &&
      parsed.items.length > 0;

    const updatePayload: Record<string, unknown> = {
      xml_storage_path: existing.xml_storage_path || xmlPath,
      pdf_storage_path: pdfPath || existing.pdf_storage_path || null,
      raw_payload: mergedRaw,
      synced_at: new Date().toISOString(),
      version: Number(existing.version || 1) + 1,
    };
    if (shouldRefreshItems) {
      updatePayload.items = parsed.items;
      updatePayload.env_tax_amount = parsed.envTaxAmount;
    }

    // Nếu bản ghi cũ đã có sẵn XML thì xóa bản XML mới upload để khỏi rác Storage
    if (existing.xml_storage_path && xmlPath !== existing.xml_storage_path) {
      await admin.storage.from(PRIVATE_BUCKET).remove([xmlPath]).catch(() => {});
    }

    const { error: updErr } = await admin
      .from("gdt_invoices")
      .update(updatePayload)
      .eq("id", existing.id);

    if (updErr) {
      await cleanupStorage();
      return jsonResp({ ok: false, error: `Lỗi cập nhật hóa đơn: ${updErr.message}` }, 500);
    }
    savedId = existing.id;
  } else {
    const { data: inserted, error: insErr } = await admin
      .from("gdt_invoices")
      .insert({
        company_id: companyRow.id,
        direction,
        source_type: "XML_UPLOAD",
        is_pos_sco: parsed.isPosSco,
        seller_tax_code: parsed.sellerTaxCode,
        seller_name: parsed.sellerName,
        buyer_tax_code: parsed.buyerTaxCode || null,
        buyer_name: parsed.buyerName || null,
        invoice_form: parsed.invoiceForm,
        invoice_series: parsed.invoiceSeries,
        invoice_no: parsed.invoiceNo,
        invoice_date: parsed.invoiceDate,
        lookup_code: parsed.lookupCode,
        tct_status: parsed.tctStatus,
        tct_status_raw: parsed.tctStatusRaw,
        total_before_tax: parsed.totalBeforeTax,
        env_tax_amount: parsed.envTaxAmount,
        total_tax: parsed.totalTax,
        total_amount: parsed.totalAmount,
        vat_group: 1,
        is_cit_deductible: true,
        items: parsed.items,
        xml_storage_path: xmlPath,
        pdf_storage_path: pdfPath,
        raw_payload: ingestMeta,
      })
      .select("id")
      .single();

    if (insErr) {
      await cleanupStorage();
      return jsonResp({ ok: false, error: `Lỗi thêm hóa đơn từ Gmail: ${insErr.message}` }, 500);
    }
    savedId = inserted.id;
  }

  return jsonResp({
    ok: true,
    action,
    id: savedId,
    direction,
    invoice_series: parsed.invoiceSeries,
    invoice_no: parsed.invoiceNo,
    invoice_date: parsed.invoiceDate,
    seller_tax_code: parsed.sellerTaxCode,
    total_amount: parsed.totalAmount,
    has_pdf: Boolean(pdfPath),
  });
});
