import { createClient } from '@supabase/supabase-js';

/**
 * Helper đọc biến môi trường cho Staging Integration Tests.
 * Chỉ kích hoạt kết nối Supabase Staging khi RUN_SUPABASE_STAGING=1 và đủ SUPABASE_URL + ANON_KEY.
 */
export function getStagingConfig() {
  const enabled = String(process.env.RUN_SUPABASE_STAGING || '').trim() === '1';
  const url = String(process.env.STAGING_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = String(process.env.STAGING_SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const serviceRoleKey = String(process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const hasCredentials = Boolean(url && anonKey && !url.includes('your-project'));
  const ready = enabled && hasCredentials;

  return {
    enabled,
    ready,
    hasServiceRole: Boolean(ready && serviceRoleKey),
    url,
    anonKey,
    serviceRoleKey,
    testUsers: {
      directorEmail: process.env.STAGING_TEST_DIRECTOR_EMAIL || '',
      directorPass: process.env.STAGING_TEST_DIRECTOR_PASSWORD || '',
      accountantEmail: process.env.STAGING_TEST_ACCOUNTANT_EMAIL || '',
      accountantPass: process.env.STAGING_TEST_ACCOUNTANT_PASSWORD || '',
      stationMgrEmail: process.env.STAGING_TEST_STATION_MGR_EMAIL || '',
      stationMgrPass: process.env.STAGING_TEST_STATION_MGR_PASSWORD || '',
      salesEmail: process.env.STAGING_TEST_SALES_EMAIL || '',
      salesPass: process.env.STAGING_TEST_SALES_PASSWORD || '',
      otherCompanyEmail: process.env.STAGING_TEST_OTHER_COMPANY_EMAIL || '',
      otherCompanyPass: process.env.STAGING_TEST_OTHER_COMPANY_PASSWORD || '',
    },
  };
}

export function createStagingAnonClient(config) {
  return createClient(config.url, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createStagingAdminClient(config) {
  if (!config.serviceRoleKey) return null;
  return createClient(config.url, config.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
