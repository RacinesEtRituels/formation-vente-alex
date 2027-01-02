-- Préparation locale uniquement : aucune application en production par ce fichier.
-- Déclarations de rétractation et file d'accusés, indépendantes des remboursements.
begin;

create table public.entreprise_withdrawals (
  id uuid primary key,
  first_name text not null check (char_length(first_name) between 1 and 120),
  last_name text not null check (char_length(last_name) between 1 and 120),
  email text not null check (char_length(email) between 3 and 254),
  contract_details text not null check (char_length(contract_details) between 1 and 2000),
  submitted_at timestamptz not null,
  receipt_text text not null,
  email_from text not null,
  merchant_email text not null,
  email_status text not null default 'pending'
    check (email_status in ('pending', 'sending', 'sent', 'attention')),
  email_attempts integer not null default 0 check (email_attempts >= 0),
  first_attempt_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  email_sent_at timestamptz,
  provider_message_id text,
  last_error_code text,
  closed_at timestamptz
);

create index entreprise_withdrawals_submitted on public.entreprise_withdrawals (submitted_at);
create index entreprise_withdrawals_open_review on public.entreprise_withdrawals (submitted_at)
  where closed_at is null and email_status <> 'sent';
create index entreprise_withdrawals_mail_queue
  on public.entreprise_withdrawals (next_attempt_at, submitted_at)
  where email_status in ('pending', 'sending');
create index entreprise_withdrawals_recipient on public.entreprise_withdrawals (lower(email), email_sent_at);

alter table public.entreprise_withdrawals enable row level security;
revoke all on public.entreprise_withdrawals from public, anon, authenticated;
grant select, insert, update, delete on public.entreprise_withdrawals to service_role;

-- Compteurs éphémères, sans adresse IP et sans lien dans la déclaration conservée.
create table public.entreprise_withdrawal_rate_limits (
  token text primary key check (token ~ '^[a-f0-9]{64}$'),
  attempts integer not null,
  created_at timestamptz not null default now()
);
create index entreprise_withdrawal_rate_expiry on public.entreprise_withdrawal_rate_limits (created_at);
alter table public.entreprise_withdrawal_rate_limits enable row level security;
revoke all on public.entreprise_withdrawal_rate_limits from public, anon, authenticated;
grant select, insert, update, delete on public.entreprise_withdrawal_rate_limits to service_role;

create function public.entreprise_withdrawal_register(
  p_id uuid, p_first_name text, p_last_name text, p_email text, p_contract_details text, p_rate_token text
) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, public
as $$
declare
  v_row public.entreprise_withdrawals;
  v_now timestamptz;
  v_reference text := 'SE-RET-' || upper(p_id::text);
  v_text text;
begin
  -- Sérialise le contrôle d'idempotence et les compteurs réseau pseudonymisés.
  perform pg_advisory_xact_lock(20270101, 22121);
  v_now := clock_timestamp();
  select * into v_row from public.entreprise_withdrawals where id = p_id;
  if found then
    if v_row.first_name is distinct from p_first_name
      or v_row.last_name is distinct from p_last_name
      or v_row.email is distinct from p_email
      or v_row.contract_details is distinct from p_contract_details then
      raise exception using errcode = 'P0001', message = 'withdrawal_conflict';
    end if;
    return to_jsonb(v_row);
  end if;

  delete from public.entreprise_withdrawal_rate_limits where created_at < v_now - interval '2 hours';
  insert into public.entreprise_withdrawal_rate_limits (token, attempts, created_at)
    values (p_rate_token, 1, v_now)
    on conflict (token) do update set attempts = entreprise_withdrawal_rate_limits.attempts + 1
    where entreprise_withdrawal_rate_limits.attempts < 10;
  if not found then
    raise exception using errcode = 'P0001', message = 'withdrawal_rate_limited';
  end if;

  -- Le texte envoyé et téléchargé est figé au dépôt, avec l'horloge du serveur.
  v_text := 'ACCUSÉ DE RÉCEPTION — DÉCLARATION DE RÉTRACTATION' || E'\n\n'
    || 'Senria Entreprise — Alexandre André BOEHLER, entrepreneur individuel (EI)' || E'\n'
    || '24 rue Gilbert Ollier, bât. A, Les Bleuets, 38780 Pont-Évêque, France' || E'\n'
    || 'SIREN : 484 314 174 — contact@senria.app — 06 79 46 76 28' || E'\n\n'
    || 'Référence du dépôt : ' || v_reference || E'\n'
    || 'Déclaration transmise en ligne et reçue le : '
    || to_char(v_now at time zone 'Europe/Paris', 'DD/MM/YYYY à HH24:MI:SS')
    || ' (heure de Paris)' || E'\n'
    || 'Horodatage UTC : ' || to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || E'\n\n'
    || 'DÉCLARATION DU CLIENT' || E'\n'
    || 'Je vous notifie ma décision de me rétracter du contrat identifié ci-dessous.' || E'\n\n'
    || 'Prénom : ' || p_first_name || E'\n'
    || 'Nom : ' || p_last_name || E'\n'
    || 'Adresse e-mail choisie pour cet accusé : ' || p_email || E'\n\n'
    || 'Contrat concerné (déclaration du client) :' || E'\n' || p_contract_details || E'\n\n'
    || 'Votre déclaration a été enregistrée. Conservez cet accusé de réception.' || E'\n'
    || 'Cet accusé constate la réception de votre déclaration. Il ne préjuge pas de son examen '
    || 'et ne constitue pas un remboursement automatique. Vos droits légaux demeurent applicables.';

  insert into public.entreprise_withdrawals (
    id, first_name, last_name, email, contract_details, submitted_at, receipt_text,
    email_from, merchant_email, next_attempt_at
  ) values (
    p_id, p_first_name, p_last_name, p_email, p_contract_details, v_now, v_text,
    'Alexandre Boehler — Senria Entreprise <contact@senria.app>', 'contact@senria.app', v_now
  ) returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create function public.entreprise_withdrawal_claim(p_id uuid default null)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, public
as $$
declare
  v_row public.entreprise_withdrawals;
  v_now timestamptz;
begin
  perform pg_advisory_xact_lock(20270101, 22122);
  v_now := clock_timestamp();
  delete from public.entreprise_withdrawal_rate_limits where created_at < v_now - interval '2 hours';
  -- Ne pas réémettre aveuglément après la fenêtre d'idempotence du fournisseur.
  update public.entreprise_withdrawals
    set email_status = 'attention', lease_token = null, lease_until = null,
        last_error_code = 'delivery_check_required'
    where email_status in ('pending', 'sending')
      and (lease_until is null or lease_until < v_now)
      and (email_attempts >= 8 or first_attempt_at < v_now - interval '23 hours'
        or (first_attempt_at is null and submitted_at < v_now - interval '23 hours'));

  select w.* into v_row from public.entreprise_withdrawals w
    where (p_id is null or w.id = p_id)
      and ((w.email_status = 'pending' and w.next_attempt_at <= v_now)
        or (w.email_status = 'sending' and w.lease_until < v_now))
      and w.email_attempts < 8
      and not exists (select 1 from public.entreprise_withdrawals older
        where lower(older.email) = lower(w.email) and older.email_status in ('pending','sending')
          and (older.submitted_at, older.id) < (w.submitted_at, w.id))
      -- Une adresse ne reçoit pas une rafale d'accusés ; ses dépôts restent acceptés.
      and (select count(*) from public.entreprise_withdrawals other
        where lower(other.email) = lower(w.email)
          and ((other.email_status = 'sent' and other.email_sent_at > v_now - interval '1 hour')
            or (other.email_status = 'sending' and other.lease_until > v_now))) < 3
    order by w.submitted_at, w.id
    limit 1 for update of w skip locked;
  if not found then return null; end if;

  update public.entreprise_withdrawals
    set email_status = 'sending', email_attempts = email_attempts + 1,
        first_attempt_at = coalesce(first_attempt_at, v_now),
        lease_token = gen_random_uuid(), lease_until = v_now + interval '1 minute'
    where id = v_row.id returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create function public.entreprise_withdrawal_complete(p_id uuid, p_lease uuid, p_provider_id text)
returns boolean language plpgsql security invoker set search_path = pg_catalog, public
as $$
begin
  update public.entreprise_withdrawals
    set email_status = 'sent', email_sent_at = clock_timestamp(),
        provider_message_id = left(p_provider_id, 200),
        lease_token = null, lease_until = null, last_error_code = null
    where id = p_id and lease_token = p_lease and email_status = 'sending';
  return found;
end;
$$;

create function public.entreprise_withdrawal_defer(p_id uuid, p_lease uuid, p_error_code text)
returns boolean language plpgsql security invoker set search_path = pg_catalog, public
as $$
begin
  update public.entreprise_withdrawals
    set email_status = case when email_attempts >= 8 or p_error_code in ('mail_http_400', 'mail_http_422')
          then 'attention' else 'pending' end,
        next_attempt_at = clock_timestamp()
          + make_interval(secs => least(900, (30 * power(2, email_attempts - 1))::integer)),
        last_error_code = left(p_error_code, 100), lease_token = null, lease_until = null
    where id = p_id and lease_token = p_lease and email_status = 'sending';
  return found;
end;
$$;

revoke all on function public.entreprise_withdrawal_register(uuid,text,text,text,text,text) from public, anon, authenticated;
revoke all on function public.entreprise_withdrawal_claim(uuid) from public, anon, authenticated;
revoke all on function public.entreprise_withdrawal_complete(uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.entreprise_withdrawal_defer(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.entreprise_withdrawal_register(uuid,text,text,text,text,text) to service_role;
grant execute on function public.entreprise_withdrawal_claim(uuid) to service_role;
grant execute on function public.entreprise_withdrawal_complete(uuid,uuid,text) to service_role;
grant execute on function public.entreprise_withdrawal_defer(uuid,uuid,text) to service_role;

create function public.entreprise_withdrawal_dispatch_once(p_ticket text)
returns boolean language plpgsql security invoker set search_path = pg_catalog, public
as $$
begin
  if p_ticket is null or p_ticket !~ '^[a-f0-9]{64}$' then return false; end if;
  delete from public.entreprise_withdrawal_rate_limits where created_at < clock_timestamp() - interval '2 hours';
  insert into public.entreprise_withdrawal_rate_limits (token, attempts)
    values (p_ticket, 1) on conflict (token) do nothing;
  return found;
end;
$$;
revoke all on function public.entreprise_withdrawal_dispatch_once(text) from public, anon, authenticated;
grant execute on function public.entreprise_withdrawal_dispatch_once(text) to service_role;

commit;
