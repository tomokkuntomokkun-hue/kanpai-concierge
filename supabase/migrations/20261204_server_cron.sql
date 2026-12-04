create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
-- 作成時は停止。コード配置と認証・接続の検証後にだけ有効にする。
do $outer$
declare task_id bigint;
begin
  if not exists(select 1 from cron.job where jobname='kanpai-nightly-maintenance') then
    select cron.schedule('kanpai-nightly-maintenance','0 15 * * *', $job$
      select net.http_post(
        url:='https://kanpai-concierge.vercel.app/api/jobs',
        headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='kanpai_cron_v1')),
        body:='{}'::jsonb,
        timeout_milliseconds:=30000
      );
    $job$) into task_id;
    perform cron.alter_job(task_id,active:=false);
  end if;
end $outer$;
