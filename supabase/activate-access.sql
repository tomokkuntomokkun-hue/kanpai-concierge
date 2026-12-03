-- APIの稼働・管理者ログインを検証してから、同一の切替作業で実行する。
-- 旧形式の予約URLは管理者による再発行が必要。既存予約を消さない。
begin;
alter table public.bookings enable row level security;
revoke all on public.bookings from anon,authenticated;
grant all on public.bookings to service_role;
revoke insert,update,delete,truncate,references,trigger on public.service_settings from anon,authenticated;
grant select on public.service_settings to anon,authenticated;
update storage.buckets set public=false,file_size_limit=6291456,
 allowed_mime_types=array['image/jpeg','image/png','image/webp'] where id='id-verifications';
-- 既存の許可ポリシーがあっても、このバケットの直接参照・書込を制限する。
-- サービスキーの署名付きアップロード・閲覧URLのみを使用する。
drop policy if exists kanpai_server_only on storage.objects;
create policy kanpai_server_only on storage.objects as restrictive for all to anon,authenticated
using(bucket_id<>'id-verifications') with check(bucket_id<>'id-verifications');
notify pgrst, 'reload schema';
commit;
