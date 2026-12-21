-- =============================================================================
-- Migration 029: Tách bạch hoàn toàn 2 mặt hàng xăng 95-III trên dữ liệu hóa đơn
-- bán ra (gdt_invoices & sales_invoices, chỉ cập nhật code/name trong cột JSONB items,
-- tuyệt đối không sửa tiền, số lít hay chứng từ sổ cái):
--   1) 01/01/2026 -> 31/05/2026: Xăng RON 95-III (mã RON95 / A95 / RON95_III)
--   2) 01/06/2026 -> nay:        Xăng E10 RON 95-III (mã E10 / RON95-E10-M3)
-- =============================================================================

WITH updated_items AS (
  SELECT
    g.id,
    g.linked_sales_invoice_id,
    (
      SELECT jsonb_agg(
        CASE
          -- Giai đoạn 01/01 -> 31/05/2026: Xăng khoáng RON 95-III
          WHEN g.invoice_date < DATE '2026-06-01'
               AND UPPER(TRIM(COALESCE(el->>'code', ''))) IN ('RON95', 'A95', 'A95-III', 'RON95_III', 'X95')
          THEN jsonb_set(el, '{name}', '"Xăng RON 95-III"'::jsonb)

          -- Giai đoạn 01/06/2026 -> nay: Dòng bán lẻ gộp ngày (BL-*) mang code cũ RON95_III -> chuyển sang RON95-E10-M3
          WHEN g.invoice_date >= DATE '2026-06-01'
               AND UPPER(TRIM(COALESCE(el->>'code', ''))) = 'RON95_III'
          THEN jsonb_set(
                 jsonb_set(el, '{code}', '"RON95-E10-M3"'::jsonb),
                 '{name}',
                 '"Xăng E10 RON 95-III"'::jsonb
               )

          -- Giai đoạn 01/06/2026 -> nay: Dòng HĐ MST mã E10 giữ nguyên code E10, tên chuẩn Xăng E10 RON 95-III
          WHEN g.invoice_date >= DATE '2026-06-01'
               AND UPPER(TRIM(COALESCE(el->>'code', ''))) IN ('E10', 'RON95-E10-M3', 'E10_RON95_III')
          THEN jsonb_set(el, '{name}', '"Xăng E10 RON 95-III"'::jsonb)

          ELSE el
        END
      )
      FROM jsonb_array_elements(g.items) AS el
    ) AS new_items
  FROM public.gdt_invoices g
  WHERE g.direction = 'OUTBOUND'
    AND jsonb_typeof(g.items) = 'array'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(g.items) AS el
      WHERE (
        g.invoice_date < DATE '2026-06-01'
        AND UPPER(TRIM(COALESCE(el->>'code', ''))) IN ('RON95', 'A95', 'A95-III', 'RON95_III', 'X95')
        AND COALESCE(el->>'name', '') <> 'Xăng RON 95-III'
      )
      OR (
        g.invoice_date >= DATE '2026-06-01'
        AND UPPER(TRIM(COALESCE(el->>'code', ''))) = 'RON95_III'
      )
    )
),
upd_gdt AS (
  UPDATE public.gdt_invoices g
     SET items = u.new_items
    FROM updated_items u
   WHERE g.id = u.id
     AND u.new_items IS NOT NULL
  RETURNING g.id, u.linked_sales_invoice_id, u.new_items
)
UPDATE public.sales_invoices s
   SET items = u.new_items
  FROM upd_gdt u
 WHERE s.id = u.linked_sales_invoice_id
   AND u.linked_sales_invoice_id IS NOT NULL;
