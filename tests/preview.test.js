import test from 'node:test';
import assert from 'node:assert/strict';
import {assertPreviewIsolation} from '../lib/preview.js';

const testEnv={VERCEL_ENV:'preview',AUTOMATION_ENABLED:'true',STRIPE_LIVE_MODE:'false',STRIPE_SECRET_KEY:'rk_test_fixture',SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test_fixture',SITE_URL:'https://kanpai-test.example.invalid',BOOKING_LINK_SECRET:'a'.repeat(32),CRON_SECRET:'b'.repeat(32)};

test('Preview: 本番Stripe、本番DB、本番通知先や本番URLの混入を拒否する',()=>{
  assert.doesNotThrow(()=>assertPreviewIsolation(testEnv));
  for(const patch of [
    {STRIPE_LIVE_MODE:'true'}, {STRIPE_SECRET_KEY:'rk_live_fixture'},
    {SUPABASE_URL:'https://hhxkpjvjhqwxupasbfne.supabase.co/'},
    {LINE_CHANNEL_ACCESS_TOKEN:'test_fixture'}, {LINE_CHANNEL_SECRET:'test_fixture'},
    {RESEND_API_KEY:'test_fixture'}, {SITE_URL:'https://kanpai-concierge.vercel.app/'},
    {BOOKING_LINK_SECRET:''}, {CRON_SECRET:''}, {SUPABASE_URL:''}
  ]) assert.throws(()=>assertPreviewIsolation({...testEnv,...patch}),/テスト環境/);
});

test('Preview: 準備途中は無効のまま起動でき、本番には変更を加えない',()=>{
  assert.doesNotThrow(()=>assertPreviewIsolation({VERCEL_ENV:'preview',STRIPE_SECRET_KEY:'rk_test_fixture'}));
  assert.doesNotThrow(()=>assertPreviewIsolation({VERCEL_ENV:'production',STRIPE_LIVE_MODE:'true',STRIPE_SECRET_KEY:'rk_live_fixture'}));
});
