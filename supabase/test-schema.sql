begin;
create table if not exists public.bookings (
id uuid default gen_random_uuid() not null primary key,
invite_code text not null unique,
user_type text default 'applicant' not null check(user_type in('applicant','guardian')),
booking_date date not null,time_slot text not null,
applicant_name text not null,applicant_email text not null,applicant_phone text not null,
applicant_id_verified boolean default false,partner_name text,partner_email text,
partner_agreed boolean default false,partner_id_verified boolean default false,
plan_price integer default 5000 not null,
payment_type text not null check(payment_type in('full','split','guardian')),
applicant_paid boolean default false,partner_paid boolean default false,
stripe_session_id_1 text,stripe_session_id_2 text,
status text default 'pending_partner' check(status in('pending_partner','pending_payment','confirmed','completed','cancelled')),
notes text,created_at timestamptz default now(),meeting_method text,
id_card_url text,face_photo_url text,partner_id_card_url text,partner_face_photo_url text,partner_phone text
);
create table if not exists public.service_settings (
id integer default 1 not null primary key,base_price integer default 5000 not null,
venue_name text default '大衆酒場 どんがめ 六甲道店' not null,
weekday_hours text default '17:00 - 19:00' not null,weekend_hours text default '13:00 - 19:00' not null,
updated_at timestamptz default now()
);
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('id-verifications','id-verifications',false,6291456,array['image/jpeg','image/png','image/webp']) on conflict(id) do nothing;


-- 既存のbookingsがある場合、既存データを保持する。
create table if not exists public.bookings (
 id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(),
 invite_code text unique not null, user_type text, meeting_method text,
 booking_date date, time_slot text, applicant_name text, applicant_phone text, applicant_email text,
 partner_name text, partner_phone text, partner_email text, partner_agreed boolean default false,
 id_card_url text, face_photo_url text, partner_id_card_url text, partner_face_photo_url text,
 plan_price integer, payment_type text, notes text, status text default 'pending_partner'
);
create table if not exists public.service_settings (id integer primary key, base_price integer not null);
insert into public.service_settings(id,base_price) values(1,5000) on conflict(id) do nothing;
grant all on public.bookings,public.service_settings to service_role;

create table if not exists public.kanpai_meta (
 booking_code text primary key, client_request_id uuid unique not null,
 created_at timestamptz not null default now(), applicant_documents_ready boolean not null default false,
 partner_documents_ready boolean not null default false, retention_at timestamptz not null,
 deletion_started_at timestamptz, documents_deleted_at timestamptz, cancelled_at timestamptz, confirmed_at timestamptz,
 payer_email text
);
create table if not exists public.kanpai_checkout (
 booking_code text not null, due_key text not null, version integer not null default 1,
 stripe_session_id text unique, url text, expires_at timestamptz,
 lease_until timestamptz, primary key(booking_code,due_key)
);
create table if not exists public.kanpai_payments (
 stripe_session_id text primary key, booking_code text not null, due_key text not null,
 amount integer not null, currency text not null, state text not null,
 payment_intent_id text, paid_at timestamptz not null default now()
);
create unique index if not exists kanpai_one_paid_obligation on public.kanpai_payments(booking_code,due_key) where state='paid';
create table if not exists public.kanpai_outbox (
 id uuid primary key default gen_random_uuid(), booking_code text not null,
 kind text not null, recipient_role text not null, channel text not null,
 created_at timestamptz not null default now(), sent_at timestamptz,
 lease_until timestamptz, attempts integer not null default 0, last_error text,
 unique(booking_code,kind,recipient_role,channel)
);
create table if not exists public.kanpai_line_nonces (
 nonce_hash text primary key, booking_code text not null, role text not null,
 expires_at timestamptz not null, consumed_at timestamptz, user_id text
);
create table if not exists public.kanpai_line_links (
 booking_code text not null, role text not null, user_id text not null,
 consented_at timestamptz not null default now(), revoked_at timestamptz,
 primary key(booking_code,role), unique(booking_code,user_id)
);
create table if not exists public.kanpai_line_groups (
 group_id text primary key, booking_code text unique not null,
 applicant_consented boolean not null default false, partner_consented boolean not null default false,
 stopped_at timestamptz, created_at timestamptz not null default now()
);
create table if not exists public.kanpai_line_messages (
 message_id text primary key, booking_code text not null, group_id text,
 user_id text not null, role text not null, body text, unsent_at timestamptz,
 received_at timestamptz not null default now()
);
create table if not exists public.kanpai_webhook_events (
 event_id text primary key, provider text not null, created_at timestamptz not null default now(),
 completed_at timestamptz, lease_until timestamptz
);

-- 非公開台帳。匿名利用者や通常ログイン利用者はサーバーAPI経由でのみアクセス。
do $$ declare t text; begin
 foreach t in array array['kanpai_meta','kanpai_checkout','kanpai_payments','kanpai_outbox','kanpai_line_nonces','kanpai_line_links','kanpai_line_groups','kanpai_line_messages','kanpai_webhook_events'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from anon, authenticated',t);
  execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;

create or replace function public.kanpai_create_booking(p_request_id uuid,p_booking jsonb,p_retention_at timestamptz)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings; price integer; begin
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select k.* into b from public.bookings k join public.kanpai_meta m on m.booking_code=k.invite_code where m.client_request_id=p_request_id;
 if found then return to_jsonb(b); end if;
 perform pg_advisory_xact_lock(hashtextextended((p_booking->>'booking_date')||':'||(p_booking->>'time_slot'),0));
 if exists(select 1 from public.bookings k left join public.kanpai_meta m on m.booking_code=k.invite_code
  where k.booking_date=(p_booking->>'booking_date')::date and k.time_slot=p_booking->>'time_slot'
   and coalesce(k.status,'') not in ('cancelled','canceled') and m.cancelled_at is null
   and (m.booking_code is null or m.confirmed_at is not null or m.created_at>now()-interval '2 hours'))
 then raise exception '予約枠が埋まっています' using errcode='23505'; end if;
 select base_price into strict price from public.service_settings where id=1;
 if price<500 or price>100000 then raise exception '料金設定を確認してください'; end if;
 insert into public.bookings(invite_code,user_type,meeting_method,booking_date,time_slot,applicant_name,applicant_phone,applicant_email,plan_price,payment_type,notes,status)
 values(p_booking->>'invite_code',p_booking->>'user_type',p_booking->>'meeting_method',(p_booking->>'booking_date')::date,p_booking->>'time_slot',p_booking->>'applicant_name',p_booking->>'applicant_phone',p_booking->>'applicant_email',price,p_booking->>'payment_type',p_booking->>'notes','pending_partner') returning * into b;
 insert into public.kanpai_meta(booking_code,client_request_id,retention_at) values(b.invite_code,p_request_id,p_retention_at);
 return to_jsonb(b);
end $$;

create or replace function public.kanpai_claim_checkout(p_code text,p_key text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare c public.kanpai_checkout; begin
 insert into public.kanpai_checkout(booking_code,due_key) values(p_code,p_key) on conflict do nothing;
 select * into strict c from public.kanpai_checkout where booking_code=p_code and due_key=p_key for update;
 if c.lease_until>now() then raise exception '決済ページを準備中です' using errcode='55P03'; end if;
 if c.stripe_session_id is not null and c.expires_at>now() then return to_jsonb(c); end if;
 if c.stripe_session_id is not null then c.version:=c.version+1; end if;
 update public.kanpai_checkout set version=c.version,stripe_session_id=null,url=null,expires_at=null,lease_until=now()+interval '90 seconds'
  where booking_code=p_code and due_key=p_key returning * into c;
 return to_jsonb(c);
end $$;

create or replace function public.kanpai_record_payment(p_session text,p_code text,p_key text,p_amount integer,p_currency text,p_intent text)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare expected integer; b public.bookings; begin
 select * into strict b from public.bookings where invite_code=p_code for update;
 if not exists(select 1 from public.kanpai_checkout where booking_code=p_code and due_key=p_key and stripe_session_id=p_session) then raise exception 'Unknown checkout'; end if;
 expected:=case when b.payment_type='split' and p_key='applicant' then ceil(b.plan_price/2.0)::int
  when b.payment_type='split' and p_key='partner' then floor(b.plan_price/2.0)::int
  when b.payment_type in ('full','guardian') and p_key='sponsor' then b.plan_price else null end;
 if expected is null or expected<>p_amount or p_currency<>'jpy' then raise exception 'Payment mismatch'; end if;
 insert into public.kanpai_payments(stripe_session_id,booking_code,due_key,amount,currency,state,payment_intent_id)
 values(p_session,p_code,p_key,p_amount,p_currency,'paid',p_intent) on conflict(stripe_session_id) do nothing;
 return true;
end $$;

create or replace function public.kanpai_claim_outbox(p_id uuid)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 update public.kanpai_outbox set lease_until=now()+interval '90 seconds',attempts=attempts+1
 where id=p_id and sent_at is null and (lease_until is null or lease_until<now()) and attempts<10;
 return found;
end $$;
create or replace function public.kanpai_claim_event(p_id text,p_provider text)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare e public.kanpai_webhook_events; begin
 insert into public.kanpai_webhook_events(event_id,provider) values(p_id,p_provider) on conflict do nothing;
 select * into strict e from public.kanpai_webhook_events where event_id=p_id for update;
 if e.completed_at is not null then return false; end if;
 if e.lease_until>now() then raise exception 'Webhook processing' using errcode='55P03'; end if;
 update public.kanpai_webhook_events set lease_until=now()+interval '90 seconds' where event_id=p_id;
 return true;
end $$;
create or replace function public.kanpai_consume_line_nonce(p_hash text,p_user text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare n public.kanpai_line_nonces; begin
 select * into n from public.kanpai_line_nonces where nonce_hash=p_hash for update;
 if not found or n.expires_at<now() or (n.consumed_at is not null and n.user_id<>p_user) then return null; end if;
 if exists(select 1 from public.kanpai_line_links where booking_code=n.booking_code and role=n.role and (user_id<>p_user or revoked_at is not null)) then
  update public.kanpai_line_groups set applicant_consented=false,partner_consented=false,stopped_at=now() where booking_code=n.booking_code;
 end if;
 insert into public.kanpai_line_links(booking_code,role,user_id) values(n.booking_code,n.role,p_user)
 on conflict(booking_code,role) do update set user_id=excluded.user_id,consented_at=now(),revoked_at=null;
 update public.kanpai_line_nonces set consumed_at=coalesce(consumed_at,now()),user_id=p_user where nonce_hash=p_hash;
 return jsonb_build_object('booking_code',n.booking_code,'role',n.role);
end $$;
-- 書類削除中の再提出を防ぎ、署名URL発行・提出・定期削除を直列化する。
-- 既存予約も削除対象に含める。旧URLは管理画面から安全なURLを再発行できる。
insert into public.kanpai_meta(booking_code,client_request_id,created_at,retention_at,applicant_documents_ready,partner_documents_ready)
select invite_code,gen_random_uuid(),coalesce(created_at,now()),
 ((booking_date::text||'T'||time_slot||':00+09:00')::timestamptz+interval '15 minutes 59 days'),
 (id_card_url is not null and face_photo_url is not null),
 (partner_id_card_url is not null and partner_face_photo_url is not null)
from public.bookings where booking_date is not null and time_slot ~ '^\d{2}:\d{2}$'
on conflict(booking_code) do nothing;

do $$ declare r record; begin
 for r in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'kanpai_%' loop
  execute format('revoke all on function %s from public,anon,authenticated',r.signature);
  execute format('grant execute on function %s to service_role',r.signature);
 end loop;
end $$;
notify pgrst, 'reload schema';

-- APIの稼働・管理者ログインを検証してから、同一の切替作業で実行する。
-- 旧形式の予約URLは管理者による再発行が必要。既存予約を消さない。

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

alter table public.service_settings enable row level security;
create policy kanpai_public_settings_read on public.service_settings for select to anon,authenticated using(true);
notify pgrst, 'reload schema';
commit;
