# 乾杯コンシェルジュ：自動化版

対象：`tomokkuntomokkun-hue/kanpai-concierge`、本番 `https://kanpai-concierge.vercel.app/`。
この実装はmainへマージし、本番Vercelにコードを配置済みです（マージコミット `6aaa4c22621d0dd73b2a35d64471b3fe7c47c6c6`）。DB・Vault・Stripe・LINEへの本番からの読み取り接続は認証付き確認APIで全件成功。実際の決済・LINE送受信・メール通知はまだ検証していません。
`AUTOMATION_ENABLED=false` が既定で、既存の予約処理を維持します。管理画面は確認済みの指定管理者だけがSupabase Authで利用できます。`WEBHOOKS_ENABLED=true` でWebhook受信だけを先に接続確認できます。このフラグは一般利用者の新API予約受付・定期処理を有効にしません。

## 実装内容

- 予約作成／書類アップロード／同意登録をサーバー経由へ移行。役割ごとの秘密URLでアクセスする。
- Stripe Checkoutの決済金額を予約時料金から作成。価格変更時の決済リンクの手動変更が不要。
- 全額払いは申込者・家族とも同じ支払い義務とCheckoutを共有。折半は別々の支払い義務を持つ。
- Stripeの署名と実際のSessionを検証して台帳へ入金反映。両者の書類提出と必要な入金がそろって受付完了。
- 申込み・参加手続き・支払い・受付完了をメール／連携済みの公式LINEに通知。重複防止と再送用台帳付き。
- 公式LINEの個別トークは予約との連携同意後に保存。グループは予約当事者双方の同意後だけ文章を保存する。
- グループの「会話保存を停止」、個別トークの連携停止、送信取消に対応。画像・音声・過去の個人トークは取得しない。
- 管理者はSupabase Authのログインで支払い・期限付き書類URL・LINE会話を確認する。
- 毎日の定期処理でサービス終了59日後から本人確認画像と連携会話を削除。画像削除失敗を完了扱いしない。

予約当事者の選択・最初の招待URLの送信・グループの作成・利用者の同意は利用者操作として残る。
会話中の「支払った」等の申告から、入金済み・費用負担の変更を推測しない。
「書類提出済み」は画像の真正性や本人性の自動判定を意味しない。当日の原本確認は従来どおり必要。
この実装はスタッフへの発注・シフト確保を行わないため、その確認手順は別に必要。

## 現在の接続状況・次の作業

1. Supabase：接続済み。既存プロジェクトrefは `hhxkpjvjhqwxupasbfne`。利用者の明示許可後、`kanpai_automation_private_ledger` を適用済み。既存予約5件を保持し、非公開台帳9個・処理6個を追加。新規台帳への公開権限0件、処理の一般利用者向け実行権限0件、サーバーの実行権限6件を検証済み。既存公開サイト用のアクセス制限は切替前のまま。
2. Stripe：接続済み。本番アカウント「乾杯コンシェルジュ はじめの一歩」で5,000円・2,500円の既存リンクを確認。サイト専用キーを利用者が作成し、VercelのProduction Secret `STRIPE_SECRET_KEY`として保存済み（値は未取得・未表示）。Webhook `we_1UilKGCjt0dZ7v8i05EMmvaV` を `/api/stripe-webhook` 宛てに5イベントで作成し、接続待ちのため `disabled` に設定済み。署名シークレット保存・コード配置・実送受信検証後に有効化する。既存Payment Linksの本番商品を削除・変更しない。
3. Vercel：管理画面へのログイン済み。本番プロジェクトID `prj_fzFNAOXz9sUr8otLkNyJUA4NenE0`。接続アプリ側は同IDでも404のためブラウザで操作。ProductionにConfigとして `SITE_URL`、`SUPABASE_URL`、`AUTOMATION_ENABLED=false` を保存済み。Production Secret `SUPABASE_SERVICE_ROLE_KEY`、`STRIPE_SECRET_KEY` の保存を管理画面で確認済み。Supabaseには新形式の `sb_secret_` キーを使用（公開コードやチャットに保存しない）。`STRIPE_WEBHOOK_SECRET` の保存を利用者画像と管理画面で確認済み。Config `STRIPE_LIVE_MODE=true`、`ADMIN_EMAIL=tomokkuntomokkun@gmail.com` を登録済み。予約URLと定期処理の秘密キーはSupabase Vaultで生成・暗号化保存済み。サーバー権限とroleの両方で保護した `kanpai_server_config()` から取得する。Supabase AuthのSite URLを本番サイトに設定し、戻り先 `https://kanpai-concierge.vercel.app/?admin=1` を追加。利用者が選択を任せる旨を回答したため、Supabase管理者と同じGmailを選び、管理者Authユーザーへ招待メールを送信済み。利用者がスマホで招待リンクを確認済みと回答し、DBでも管理者メール確認済みを検証。
4. LINE公式アカウント：利用者が `乾杯コンシェルジュはじめの一歩`（`@117ccgfp`）を作成済み。Messaging APIチャネル `2012981661` は利用中。利用者が `/api/line-webhook` を保存し、Production Secret `LINE_CHANNEL_SECRET` と `LINE_CHANNEL_ACCESS_TOKEN` を登録済み。管理画面で2キーの保存を確認し、Production Config `LINE_OFFICIAL_ID=@117ccgfp` を追加済み。利用者からグループ参加許可の設定完了報告あり。Webhook受信・同意後の保存と返信は未検証。
5. メール：ResendのAPIキーと検証済み送信元アドレス／ドメインが必要。Resendの無料テスト送信元を一般顧客向けに流用しない。

秘密キー、サービスキー、チャネルシークレットはチャットやGitHubへ貼らず、Vercelの秘密の環境変数へ設定する。

## 接続後の切替手順（実装担当者用）

1. 既存Supabaseの実スキーマ・RLS・Storageポリシー・バケットを読み取り確認し、バックアップを確保する。
2. `supabase/migrations/20261204_automation.sql` はSupabaseへ適用済み（`kanpai_automation_private_ledger`）。再適用前には適用履歴を確認する。
   SQL Editor：`https://supabase.com/dashboard/project/hhxkpjvjhqwxupasbfne/sql/new`
3. プレビュー環境にはテスト用プロジェクト・Stripeテストキーを設定し、本番の個人情報を使わず検証する。
4. `.env.example` の項目を対象Vercelプロジェクトの環境変数に登録する。
   `BOOKING_LINK_SECRET` と `CRON_SECRET` は `kanpai_server_vault` で生成し、Vaultへ保存済み（値は出力しない）。Vercelに未設定なら、サーバー限定RPCから読み込む。手作業で作り直さない。
   `BOOKING_LINK_SECRET` の変更で発行済みのURLが無効になるため、運用中に無計画に変更しない。
5. Supabase Authへ管理者メールを登録し、サイトURL・リダイレクト許可URLを設定する。`ADMIN_EMAIL` に指定した確認済みメールだけを管理者として認める。
   Authのログインメールが送れる設定も確認する。本人確認画面はメールログインの完了後に開く。
6. Stripeの通知先を `/api/stripe-webhook` に設定。
   対象イベント：`checkout.session.completed`、`checkout.session.async_payment_succeeded`、`checkout.session.async_payment_failed`、`charge.refunded`、`charge.dispute.created`。
   Stripeが発行する署名シークレットを `STRIPE_WEBHOOK_SECRET` に登録する。
   テスト／本番を分け、本番でだけ `STRIPE_LIVE_MODE=true` にする。
7. LINE公式アカウントを利用者本人の管理下で作成し、Messaging APIを有効化する。
   Webhook URLは `/api/line-webhook`。Webhookを有効化し、グループ参加を許可する。
   チャネルシークレット・アクセストークン・公式IDを環境変数へ設定。既定の応答メッセージとの重複も確認する。
8. Resendの送信元を検証して `RESEND_API_KEY` と `MAIL_FROM` を設定する。
9. 旧形式のURLからの切替を管理者画面で準備し、既存予約の新しいURLを必要な方へ案内する。
   旧Payment Linksで支払った既存決済は切替前に照合する。本実装の自動入金確認は新Checkout用であり、過去の決済を勝手に支払済みと推定しない。
10. APIのプレビュー検証後、コード反映と同時に `supabase/activate-access.sql` を適用し `AUTOMATION_ENABLED=true` を有効化。
    予約テーブルと本人確認バケットをサーバー経由のみにする。旧管理者パスワードや古いHTMLからアクセスできないことを確認する。
11. Supabase Cron `kanpai-nightly-maintenance` がVaultの専用キーで `/api/jobs` を認証付き実行する。`kanpai_server_cron` で毎日15:00 UTC（日本時間0:00）を登録済みだが、現在は停止中。
    `/api/jobs?mode=verify` は同じキーで認証した接続確認専用。準備中にも利用でき、予約更新・決済作成・通知送信・画像削除を行わず、接続可否のみ返す。
    稼働確認後、対象Cronだけを有効化する。処理失敗・削除残件の監視を設定する。
    1回50予約までなので件数が増える場合はSupabase Cron等で頻度を上げる。
12. テスト決済・Webhook再送・実通知先へのテスト送信・未来/期限切れのテスト画像削除で接続を検証してから、本番の利用者受付を開始する。

テスト環境での検証をもって本番の接続確認済みとは扱わない。
個人データを含む本番DBの削除テストは行わない。

## 検証

```sh
npm ci
npm test
```

Nodeのテスト、PostgreSQL互換のPGliteによる実SQL実行、JSDOMによる利用者画面の検証。
役割別負担・入金前の確定防止・SQL権限・重複予約・決済の排他・署名検証・LINEの同意と停止・画像削除の失敗復旧・通知の再送を検証する。
実際の外部API送受信、実Supabaseの既存スキーマ、実ブラウザのLINEへの遷移は接続後に検証する。

## 主な根拠

- LINE受信： https://developers.line.biz/ja/docs/messaging-api/receiving-messages/
- LINEグループ： https://developers.line.biz/ja/docs/messaging-api/group-chats/
- LINE署名： https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/
- LINE再送： https://developers.line.biz/en/docs/messaging-api/retrying-api-request/
- Stripe入金確認： https://docs.stripe.com/checkout/fulfillment
- Supabase署名付きアップロード： https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl
- Resend送信： https://resend.com/docs/api-reference/emails/send-email
- Vercel定期実行： https://vercel.com/docs/cron-jobs

## 受信テスト

公式LINEの個別トークで `接続確認` を送ると接続テストの返信を行います。このテスト文は会話台帳に保存しません。Webhook自体のイベントIDは重複処理防止のため記録します。グループ参加許可は利用者から設定済みの報告あり。Webhookの利用・応答メッセージの重複と実際の返信は引き続き確認します。

## 最新の準備状況

- 管理者 `tomokkuntomokkun@gmail.com` のメール確認済みを実DBで検証。管理画面は一般受付の切替前でも確認済み管理者だけが利用可能。
- Vercel Productionに `WEBHOOKS_ENABLED=true` を保存。コードの再配置後に署名付きWebhook受信を確認する。`AUTOMATION_ENABLED=false` とCron停止は維持。
- 54件のテスト成功。準備中のWebhookと管理画面を許可しても一般利用者の新API予約受付は停止し、無署名Webhook・未確認管理者を拒否することを検証。
- 既存予約5件は今後の日付で、既存本人確認ファイル16個とともに保持。切替時には既存URLの移行方法を整え、過去リンクを突然利用できなくしない。現時点の期限削除対象は0件。

## LINE検証のタイムアウト対策

LINE専用の受信口はWeb Standard Requestの元バイトで署名を検証し、正式な空イベント確認にはVault・DB・決済SDKを読み込まず200を返す。実イベントは従来の同意・重複防止処理の完了後にだけ成功応答し、失敗を成功扱いして取りこぼさない。
`/api/jobs?mode=verify-line` はVaultのCronキーで認証したPOSTだけを許可する。LINEに設定済みの受信URLが本番URLと一致することを確認してから公式のWebhook検証APIを呼ぶ。LINEの設定変更・チャット送信・決済・予約変更・画像削除はしない。

## 管理者本人の予約でLINE連携を確認

一般受付の切替前でも、確認済み管理者のメールと申込者メールが一致する予約だけに、会話保存の案内付きLINE連携ボタンを表示する。`admin-line-token` は認証済みPOST専用で、本人以外・キャンセル済み・保存期間終了・削除中の予約を拒否する。役割はサーバーで申込者に固定。実際の連携は本人が公式LINEでワンタイムの連携メッセージを送信した後にだけ成立する。管理画面は予約別の連携済み役割を表示し、利用者のLINE IDは応答しない。

本番LINE公式テストで200/OK、保存キーの形式・Webhook有効を確認。利用者が実際の接続確認返信を受信し、応答メッセージ停止後に返信1通のみとなったことを報告。Webhook再送オンは利用者画像で確認。一般受付の切替・Stripe Webhookの有効化・メール接続は未完了。

## 2026-12-04 本番切替準備

利用者が既存5件をすべて練習用と確認し、削除を明示依頼。対象5件・紐づく保存画像16点・LINE会話1件・連携・nonce・関連台帳を削除し、予約0件・画像0件・管理者と接続設定保持を実DBで確認。Stripe通知先 `we_1UilKGCjt0dZ7v8i05EMmvaV` を既存の5イベントのまま有効化済み。実カード決済は実施していない。

切替前の受付は旧公開DB経由へフォールバックせず、準備中と案内する。旧HTML2ファイルは配信から撤去。本人確認画像はサーバー発行の署名付きURLのみで扱う。`activate-access.sql` は旧公開権限・広い予約ポリシーを撤去し、一般利用者の料金変更も禁止する。Vercel `AUTOMATION_ENABLED` の編集で本人確認が必要なため、一般受付はまだ切替前。メール通知（Resend）は未接続。Stripeの実際の入金反映、メール通知、受付の実操作確認が完了するまでは全面稼働完了と扱わない。

## 通知方式：LINEを先行

利用者はドメイン購入・メール通知を後日にし、現在の無料URLとLINE通知で仕上げることを選択。ドメイン購入操作は未実行。Resend設定は不要な保留作業として扱う。メール送信が未設定ならメール通知行を作成せず、予約ページでもメール通知をしないこととLINE連携が必要なことを明示する。全額払い・折半の不要な支払担当者には通知しない。保護者本人が申込者兼支払担当者の場合は申込者へまとめる。

LINE未連携は配信失敗に数えず再試行回数を消費しない。未連携待ちで全体の通知列を塞がず、利用者の連携完了時に予約単位で再送する。同じ通知のLINE Retry Keyを固定して二重送信を避ける。54項目のテスト成功。

`kanpai_activate_private_access` は本番に適用済み。匿名・一般認証利用者の予約テーブル参照／書込・料金更新を拒否し、Storageに制限ポリシーと6MB/JPEG・PNG・WebPの制限を設定。実HTTPでも匿名の予約参照401、旧HTML404、無署名Stripe通知400を確認。管理者は保持。Vercel `AUTOMATION_ENABLED=false` とCron停止は継続しており、Vercel本人確認後の切替と、本番APIでの予約・画像・入金反映の動作確認が残る。
