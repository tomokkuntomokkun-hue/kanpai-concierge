-- APIの稼働・管理者ログインを検証してから、同一の切替作業で実行する。
-- 旧形式の予約URLは管理者による再発行が必要。既存予約を消さない。
begin;
alter table public.bookings enable row level security;
revoke all on public.bookings from public,anon,authenticated;
grant all on public.bookings to service_role;
-- 旧画面の広い許可を撤去。今後GRANTが追加されても匿名参照を復活させない。
drop policy if exists "Anyone can create booking" on public.bookings;
drop policy if exists "View booking by invite_code" on public.bookings;
drop policy if exists "Update booking by invite_code" on public.bookings;
drop policy if exists allow_public_insert_bookings on public.bookings;
drop policy if exists allow_public_select_bookings on public.bookings;
drop policy if exists allow_public_update_bookings on public.bookings;
revoke insert,update,delete,truncate,references,trigger on public.service_settings from public,anon,authenticated;
grant select on public.service_settings to anon,authenticated;
drop policy if exists allow_public_update_settings on public.service_settings;
drop policy if exists allow_public_select_settings on public.service_settings;
update storage.buckets set public=false,file_size_limit=6291456,
 allowed_mime_types=array['image/jpeg','image/png','image/webp'] where id='id-verifications';
-- 既存の許可ポリシーがあっても、このバケットの直接参照・書込を制限する。
-- サービスキーの署名付きアップロード・閲覧URLのみを使用する。
drop policy if exists kanpai_server_only on storage.objects;
create policy kanpai_server_only on storage.objects as restrictive for all to anon,authenticated
using(bucket_id<>'id-verifications') with check(bucket_id<>'id-verifications');
notify pgrst, 'reload schema';
commit;
