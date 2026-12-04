-- 予約URL用と定期処理用の秘密値をサーバー側で生成する。値をSQL結果へ返さない。
do $$
begin
  if not exists(select 1 from vault.secrets where name='kanpai_booking_link_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'kanpai_booking_link_v1','Kanpai booking capability signing key; retain for existing links');
  end if;
  if not exists(select 1 from vault.secrets where name='kanpai_cron_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'kanpai_cron_v1','Kanpai scheduled job authentication');
  end if;
end $$;

create or replace function public.kanpai_server_config()
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception 'server access required' using errcode='42501';
  end if;
  return jsonb_build_object(
    'BOOKING_LINK_SECRET',(select decrypted_secret from vault.decrypted_secrets where name='kanpai_booking_link_v1'),
    'CRON_SECRET',(select decrypted_secret from vault.decrypted_secrets where name='kanpai_cron_v1')
  );
end $$;
revoke all on function public.kanpai_server_config() from public,anon,authenticated;
grant execute on function public.kanpai_server_config() to service_role;
comment on function public.kanpai_server_config() is 'Server-only access to two explicitly named Kanpai Vault secrets. SECURITY DEFINER avoids granting service_role access to all Vault secrets.';
notify pgrst, 'reload schema';
