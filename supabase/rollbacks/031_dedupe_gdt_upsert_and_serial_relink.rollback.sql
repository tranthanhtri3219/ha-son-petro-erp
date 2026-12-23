-- Rollback Migration 031
DELETE FROM public.station_invoice_serials
 WHERE invoice_serial IN ('1C26MPA', '1C26MPB', '1C26MPC')
   AND station_id IN (
     SELECT id FROM public.stations WHERE UPPER(TRIM(station_code)) = 'HSP-CH18'
   );
-- Để khôi phục hàm RPC cũ nếu cần, chạy lại Migration 018 & 028.
