// Follow this setup guide to integrate the Deno language server with your editor:
// https://deno.land/manual/getting_started/setup_your_environment
// This code runs on Supabase Edge Functions (Deno runtime)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { buildWhitelistCorsHeaders, enforceEdgeSecurity } from "../_shared/security.ts";

interface RequestPayload {
  fromDate?: string;
  toDate?: string;
  serials?: string[];
  baseUrl?: string;
}

serve(async (req: Request) => {
  const { headers: corsHeaders, originAllowed } = buildWhitelistCorsHeaders(req);

  // 1. Handle CORS Preflight
  if (req.method === "OPTIONS") {
    if (!originAllowed) {
      return new Response(JSON.stringify({ ok: false, error: "CORS_ORIGIN_DENIED" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("ok", { headers: corsHeaders });
  }

  if (!originAllowed) {
    return new Response(JSON.stringify({ ok: false, error: "CORS_ORIGIN_DENIED" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  const security = await enforceEdgeSecurity(req, corsHeaders, {
    functionName: "minvoice-sync",
    allowedRoles: ["DIRECTOR", "ACCOUNTANT"],
    maxRequestsPerMinute: 20,
  });
  if (!security.ok && security.response) {
    return security.response;
  }

  try {
    const payload: RequestPayload = await req.json().catch(() => ({}));
    const fromDate = payload.fromDate || new Date().toISOString().slice(0, 10);
    const toDate = payload.toDate || fromDate;
    const serials = payload.serials || ["1C26THS"];

    // 2. Đọc thông tin xác thực an toàn từ Supabase Secrets (Environment Variables)
    const baseUrl =
      payload.baseUrl ||
      Deno.env.get("MINVOICE_BASE_URL") ||
      "https://0317729257.minvoice.app";
    const username = Deno.env.get("MINVOICE_USERNAME") || "minvoice_api_hason";
    const password = Deno.env.get("MINVOICE_PASSWORD") || "";
    const taxCode = Deno.env.get("MINVOICE_TAX_CODE") || "0317729257";

    // 3. Quy trình gọi API M-Invoice Bước 1: Đăng nhập lấy Bearer Token
    let token = "";
    try {
      const loginRes = await fetch(`${baseUrl}/api/Account/Login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          password,
          ma_dvcs: taxCode,
        }),
        signal: AbortSignal.timeout(12000),
      });

      if (loginRes.ok) {
        const loginData = await loginRes.json();
        token = loginData?.token || loginData?.access_token || "";
      }
    } catch (loginErr) {
      console.warn("M-Invoice Login API warning:", loginErr);
    }

    // 4. Quy trình gọi API M-Invoice Bước 2: Kéo danh sách hóa đơn bán ra
    // Lưu ý: Endpoint bên dưới có thể điều chỉnh tùy theo tài liệu API M-Invoice cấp (VD: /api/Invoice/GetList hoặc /api/v2/invoices)
    let rawInvoices: any[] = [];
    if (token) {
      try {
        const fetchRes = await fetch(`${baseUrl}/api/Invoice/GetList`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            from_date: fromDate,
            to_date: toDate,
            serials: serials,
            tax_code: taxCode,
          }),
          signal: AbortSignal.timeout(12000),
        });

        if (fetchRes.ok) {
          const resData = await fetchRes.json();
          rawInvoices = Array.isArray(resData?.data) ? resData.data : Array.isArray(resData) ? resData : [];
        }
      } catch (fetchErr) {
        console.warn("M-Invoice Fetch API warning:", fetchErr);
      }
    }

    // 5. Chuẩn hóa dữ liệu trả về đúng schema salesInvoices của frontend Hà Sơn Petro - E-Office
    const normalizedInvoices = rawInvoices.map((inv: any, idx: number) => {
      const serial = inv.khieu || inv.serial || serials[0] || "1C26THS";
      const invoiceNo = String(inv.so_hd || inv.invoice_no || idx + 1).padStart(7, "0");
      const invDate = String(inv.ngay_hd || inv.invoice_date || fromDate).slice(0, 10);
      const buyerName = inv.ten_nm || inv.buyer_name || "Khách mua lẻ";
      const buyerTaxCode = inv.mst_nm || inv.buyer_tax_code || "";
      const preTax = Number(inv.tien_chua_thue || inv.pre_tax_amount || 0);
      const vat = Number(inv.tien_thue || inv.vat_amount || 0);
      const total = Number(inv.tong_tien || inv.total_amount || preTax + vat);
      const rawStatus = String(inv.trang_thai || inv.status || "SIGNED").toUpperCase();

      const invoiceStatus =
        rawStatus.includes("HUY") || rawStatus.includes("CANCEL")
          ? "CANCELLED"
          : rawStatus.includes("DIEU_CHINH") || rawStatus.includes("ADJUST")
          ? "ADJUSTED"
          : "SIGNED";

      const itemName = inv.ten_hang || inv.item_name || "Xăng E10 RON 95-III";
      const itemLower = itemName.toLowerCase();
      const isFuel =
        itemLower.includes("xăng") ||
        itemLower.includes("ron") ||
        itemLower.includes("e5") ||
        itemLower.includes("e10") ||
        itemLower.includes("do") ||
        itemLower.includes("diesel");

      return {
        id: `sinv-live-${serial}-${invoiceNo}`,
        unique_key: `${serial}_${invoiceNo}`,
        serial,
        invoice_no: invoiceNo,
        invoice_date: invDate,
        station_id: inv.station_id || 1,
        station_code: inv.station_code || "HSP-CH01",
        buyer_name: buyerName,
        buyer_tax_code: buyerTaxCode,
        buyer_address: inv.dia_chi_nm || "TP. Hồ Chí Minh",
        payment_method: inv.hinh_thuc_tt || "TM/CK",
        invoice_status: invoiceStatus,
        classification: buyerTaxCode && buyerTaxCode.length >= 8 ? "B2B_CREDIT" : "RETAIL",
        matched_customer_id: null,
        lines: [
          {
            item_code: isFuel ? (itemLower.includes("do") ? "DO_005S" : "RON95_III") : "LUBE_GENERIC",
            item_name: itemName,
            is_fuel: isFuel,
            unit: isFuel ? "Lít" : "Hộp",
            quantity: Number(inv.so_luong || 1),
            unit_price: Number(inv.don_gia || total),
            pre_tax_amount: preTax,
            vat_rate: Number(inv.thue_suat || 10),
            vat_amount: vat,
            total_amount: total,
          },
        ],
        total_pre_tax: preTax,
        total_vat: vat,
        total_amount: total,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: "MINVOICE_API",
        pulled_at: new Date().toISOString(),
      };
    });

    return new Response(
      JSON.stringify({
        ok: true,
        count: normalizedInvoices.length,
        invoices: normalizedInvoices,
        meta: {
          fromDate,
          toDate,
          serials,
          pulled_at: new Date().toISOString(),
        },
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      }
    );
  } catch (error: any) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: error.message || "Lỗi xử lý kéo hóa đơn M-Invoice",
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      }
    );
  }
});
