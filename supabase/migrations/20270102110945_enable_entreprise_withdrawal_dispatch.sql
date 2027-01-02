-- NE PAS EXÉCUTER avant accord de publication, migration et déploiement de la fonction.
-- Le secret Vault ci-dessous doit correspondre à WITHDRAWAL_DISPATCH_SECRET.
-- Aucune valeur secrète n'est inscrite dans le texte de la tâche cron.
begin;
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron')
    or not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise exception 'pg_cron et pg_net doivent être disponibles';
  end if;
  if to_regprocedure('extensions.hmac(bytea,bytea,text)') is null then
    raise exception 'La fonction HMAC de pgcrypto est requise dans le schéma extensions';
  end if;
  if to_regclass('public.system_events') is null then
    raise exception 'Le journal de suivi est requis pour les alertes de rétractation';
  end if;
  if (select count(*) from information_schema.columns where table_schema='public' and table_name='system_events'
    and column_name in ('source','event_type','severity','title','description','payload','created_at')) <> 7 then
    raise exception 'Le schéma du journal de suivi doit être compatible avant activation';
  end if;
  if not exists (select 1 from vault.decrypted_secrets
    where name = 'senria_entreprise_withdrawal_dispatch_secret' and length(decrypted_secret) >= 32) then
    raise exception 'Configurer le secret de reprise dans Vault et dans la fonction avant activation';
  end if;
end;
$$;

-- Ne modifier aucun droit des autres services utilisant pg_net. La file peut
-- être lisible dans les anciennes versions : aucun secret durable ne doit y passer.
do $$
begin
  if has_table_privilege('anon', 'vault.decrypted_secrets', 'select')
    or has_table_privilege('authenticated', 'vault.decrypted_secrets', 'select') then
    raise exception 'Les secrets Vault doivent être privés avant activation de la reprise';
  end if;
end;
$$;

-- Alertes dans le journal existant de Pilotage360, sans donnée de client ni e-mail.
create or replace function public.entreprise_withdrawal_health_tick()
returns void language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_pending integer;
  v_volume integer;
begin
  perform pg_advisory_xact_lock(20270102, 22123);
  select count(*) into v_pending from public.entreprise_withdrawals
    where closed_at is null and (email_status = 'attention'
      or (email_status <> 'sent' and submitted_at < v_now - interval '15 minutes'));
  select count(*) into v_volume from public.entreprise_withdrawals
    where submitted_at > v_now - interval '1 hour';
  if v_pending > 0 and not exists (select 1 from public.system_events
    where event_type = 'senria.withdrawal.backlog' and created_at > v_now - interval '1 hour') then
    insert into public.system_events(source, event_type, severity, title, description, payload)
    values ('Supabase', 'senria.withdrawal.backlog', 'error', 'Senria Entreprise : accusés de rétractation à vérifier',
      'Des accusés attendent un contrôle. Consulter les dossiers privés de rétractation.',
      jsonb_build_object('pending_count', v_pending));
  end if;
  if v_volume >= 30 and not exists (select 1 from public.system_events
    where event_type = 'senria.withdrawal.volume' and created_at > v_now - interval '1 hour') then
    insert into public.system_events(source, event_type, severity, title, description, payload)
    values ('Supabase', 'senria.withdrawal.volume', 'warning', 'Senria Entreprise : volume de rétractations anormal',
      'Contrôler les abus possibles et la réputation du domaine d’envoi.', jsonb_build_object('last_hour_count', v_volume));
  end if;
end;
$$;
revoke all on function public.entreprise_withdrawal_health_tick() from public, anon, authenticated;
grant execute on function public.entreprise_withdrawal_health_tick() to service_role;

create or replace function public.entreprise_withdrawal_dispatch_tick()
returns bigint language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  v_timestamp text := floor(extract(epoch from clock_timestamp()))::bigint::text;
  v_secret text;
  v_signature text;
begin
  begin
    perform public.entreprise_withdrawal_health_tick();
  exception when others then
    -- Un incident du journal ne doit pas empêcher l'accusé au client.
    raise warning 'withdrawal_health_check_unavailable';
  end;
  delete from public.entreprise_withdrawal_rate_limits
    where created_at < clock_timestamp() - interval '2 hours';
  if not exists (select 1 from public.entreprise_withdrawals where
    (email_status = 'pending' and next_attempt_at <= clock_timestamp())
    or (email_status = 'sending' and lease_until < clock_timestamp())
    or (email_status in ('pending','sending') and (lease_until is null or lease_until < clock_timestamp())
      and (email_attempts >= 8 or first_attempt_at < clock_timestamp() - interval '23 hours'
        or (first_attempt_at is null and submitted_at < clock_timestamp() - interval '23 hours')))) then
    return null;
  end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets
    where name = 'senria_entreprise_withdrawal_dispatch_secret';
  if v_secret is null or length(v_secret) < 32 then raise exception 'Secret de reprise absent'; end if;
  v_signature := encode(extensions.hmac(convert_to('withdrawal-dispatch-v1|' || v_timestamp, 'UTF8'),
    convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');
  return net.http_post(
    url := 'https://fjfutavsdlnernwtdsfu.supabase.co/functions/v1/entreprise-withdrawal/dispatch',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'X-Withdrawal-Dispatch-Timestamp', v_timestamp,
      'X-Withdrawal-Dispatch-Signature', v_signature),
    body := '{}'::jsonb, timeout_milliseconds := 45000
  );
end;
$$;
revoke all on function public.entreprise_withdrawal_dispatch_tick() from public, anon, authenticated;
grant execute on function public.entreprise_withdrawal_dispatch_tick() to service_role;
select cron.schedule('senria-entreprise-withdrawal-receipts', '* * * * *',
  'select public.entreprise_withdrawal_dispatch_tick();');
commit;
