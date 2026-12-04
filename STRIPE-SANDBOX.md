# Stripe sandbox verification (2026-12-05 JST)

Branch: `test/stripe-checkout-20261205`. Production `main` is unchanged.

- Authorized Stripe sandbox: `acct_1UiC1xEEvs6HmCvd`; no Checkout Sessions at initial read.
- User created a restricted Checkout Sessions create key named `kanpai-checkout-test` and saved it as Vercel Preview Secret `STRIPE_SECRET_KEY`. Secret value was not shared in chat or source.
- Preview must use a separate Supabase project and its own server key, booking-link secret, cron secret, and site URL. User selected the same organization `yqgchhdealearfbiodeb`; quote was $0/month on the free plan. Separate project `kanpai-checkout-test` (`jbzgpuvrnurwqnpccvka`, Tokyo) was created ACTIVE_HEALTHY. Do not connect the production database.
- Do not add production LINE or Resend credentials to Preview. Actual LINE push delivery was verified separately in production and its synthetic records were removed.
- Test webhook must point at this branch's stable Preview URL and use its own signing secret. Keep `STRIPE_LIVE_MODE=false` and `WEBHOOKS_ENABLED=true`.
- Keep `AUTOMATION_ENABLED` disabled until all isolated connection settings exist. Never redeploy production to pick up a Preview-only key.
- Preview guard rejects live Stripe keys, live mode, the production Supabase URL, production site URL, notification credentials, or missing isolated secrets when automation is enabled.
- Isolated test schema applied as `kanpai_isolated_test_schema`: 11 tables have RLS; bookings/private ledgers have no anonymous read/write; price settings read-only; private 6MB image bucket. Booking count remains zero. Security advisor reports only intentional no-policy private server tables.
- Preview settings saved as Secrets: SUPABASE_URL (new test project), BOOKING_LINK_SECRET and CRON_SECRET (new independent random values), STRIPE_LIVE_MODE=false, AUTOMATION_ENABLED=false, WEBHOOKS_ENABLED=false, SITE_URL (test branch alias). Production entries remained separate.
- Preview branch alias: https://kanpai-concierge-git-test-stripe-check-4bc66c-motoki-s-projects.vercel.app . Initial Preview deployment `dpl_CzWLJqq9kcYmQofera4LSRuVL3Mv` was Ready before the configuration was added; redeploy after remaining secrets are configured.
- Supabase default test server key could not yet be copied/revealed successfully in the browser (clipboard empty, UI still masked). Ask user to save it directly as Preview Secret `SUPABASE_SERVICE_ROLE_KEY`; never request the value in chat. Test webhook has not been created, signing secret missing, and external payment test has not run.
- Local validation: 56 tests pass, including two added tests for Preview isolation. This is not a completed external payment test.

## Remaining test sequence

1. Create the isolated test database only after organization selection and any required cost confirmation. Install base booking tables and the existing guarded migrations; private Storage; fake identities and TEST ONLY images only.
2. Configure Preview secrets privately. Correct the Preview frontend's Supabase public settings for test admin auth; never copy real booking data.
3. Deploy the Preview branch, create the sandbox webhook, and set its signing secret privately in Preview. Verify unsigned/tampered notifications are rejected.
4. Create an actual app booking, complete both synthetic document submissions and consent, and open app-created Checkout. Verify exact JPY amounts and correct metadata; payment remains pending until successful test payment.
5. Complete hosted Checkout with Stripe test card data only. Verify actual signed event delivery, one ledger entry, and the expected paid/confirmed state. Verify split payment does not confirm after only one side pays.
6. Replay the same event and verify no extra payment row or duplicate confirmation. Test failure/cancel flow without marking the booking paid.
7. Delete only synthetic test records/images after recording non-secret results. Retain evidence in this document. Do not describe test success as live payment verification.
