-- Publicación programada desde el servidor: la app ya no necesita estar abierta.
-- Cada minuto (pg_cron + pg_net, gratis) se llama a la función `run-scheduled`, que publica lo vencido.
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Reserva una publicación vencida para el servidor (equivale a claim_post, pero sin sesión de usuario).
-- Devuelve lo que hay que publicar, o null si ya no corresponde (otra sesión la tomó, se cambió o se eliminó).
create or replace function public.claim_due_post(p_ws uuid, p_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cur public.posts%rowtype;
begin
  select * into cur from public.posts where user_id = p_ws and id = p_id for update;
  if not found then return null; end if;
  if cur.data->>'status' <> 'scheduled'
    or coalesce((cur.data->>'scheduledAt')::numeric, 0) > extract(epoch from clock_timestamp()) * 1000 then
    return null;
  end if;
  update public.posts set data = cur.data || '{"status": "publishing"}'::jsonb, updated_at = now() where user_id = p_ws and id = p_id;
  return cur.data;
end
$$;
revoke all on function public.claim_due_post(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_due_post(uuid, text) to service_role;

select cron.schedule(
  'publish-scheduled',
  '* * * * *',
  $$ select net.http_post(
       url := 'https://bknwnurzxaxtkgnrriva.supabase.co/functions/v1/run-scheduled',
       headers := '{"Content-Type": "application/json"}'::jsonb,
       body := '{}'::jsonb
     ) $$
);
