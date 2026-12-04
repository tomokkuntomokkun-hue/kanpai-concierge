import {check} from './domain.js';

// Preview deployments may only use isolated test services. Production does not
// read these rules; keep its existing runtime settings unchanged.
export function assertPreviewIsolation(env) {
  if(env.VERCEL_ENV!=='preview') return;
  const message='テスト環境の接続設定を確認しています。';
  check(env.STRIPE_LIVE_MODE!=='true',503,message);
  check(!env.STRIPE_SECRET_KEY || /^(rk|sk)_test_/.test(env.STRIPE_SECRET_KEY),503,message);
  check(!env.SUPABASE_URL || (new URL(env.SUPABASE_URL).hostname!=='hhxkpjvjhqwxupasbfne.supabase.co'),503,message);
  check(!env.LINE_CHANNEL_ACCESS_TOKEN && !env.LINE_CHANNEL_SECRET && !env.RESEND_API_KEY,503,message);
  if(env.AUTOMATION_ENABLED==='true') {
    check(!!env.SUPABASE_URL && !!env.SUPABASE_SERVICE_ROLE_KEY,503,message);
    check(/^https:\/\//.test(env.SITE_URL || '') && new URL(env.SITE_URL).hostname!=='kanpai-concierge.vercel.app',503,message);
    check((env.BOOKING_LINK_SECRET || '').length>=32 && (env.CRON_SECRET || '').length>=32,503,message);
  }
}
