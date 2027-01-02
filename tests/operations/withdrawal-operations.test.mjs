import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createDispatchProof } from '../../supabase/functions/_shared/entreprise-withdrawal.ts';

const image = 'public.ecr.aws/supabase/postgres:17.6.1.106';
const run = (args, options = {}) => spawnSync(args[0], args.slice(1), { encoding: 'utf8', ...options });

test('activation locale : Vault, cron, preuve SQL/serveur, absence de secret en file et alertes', () => {
  assert.equal(run(['docker', 'image', 'inspect', image]).status, 0, 'Image Supabase requise, aucune image téléchargée automatiquement');
  const container = `senria-withdrawal-ops-${randomUUID().slice(0, 8)}`;
  const start = run(['docker', 'run', '--pull=never', '--rm', '-d', '--network', 'none', '--name', container,
    '-e', 'POSTGRES_PASSWORD=local-test-only', image, 'postgres', '-D', '/etc/postgresql',
    '-c', 'cron.database_name=postgres', '-c', 'cron.launch_active_jobs=off']);
  assert.equal(start.status, 0, start.stderr);
  const sql = (query, { fail = false } = {}) => {
    const result = run(['docker', 'exec', '-i', container, 'psql', '-X', '-q', '-A', '-t', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'], { input: query });
    if (!fail) assert.equal(result.status, 0, result.stderr);
    return fail ? result : result.stdout.trim();
  };
  try {
    const deadline = Date.now() + 25000;
    let ready = false;
    while (Date.now() < deadline) {
      if (run(['docker', 'exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).status === 0) { ready = true; break; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    }
    assert.ok(ready, 'Démarrage de la base locale');
    sql(`do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
      end $$;
      create extension if not exists pg_cron;
      create extension if not exists pg_net;
      create extension if not exists supabase_vault cascade;
      create schema if not exists extensions;
      create extension if not exists pgcrypto with schema extensions;
      create table public.system_events (
        id uuid primary key default gen_random_uuid(), source text not null,
        event_type text not null, severity text not null, title text not null,
        description text, payload jsonb, created_at timestamptz not null default now());`);
    sql(readFileSync(new URL('../../supabase/migrations/20270102110930_entreprise_withdrawals.sql', import.meta.url), 'utf8'));
    const operations = readFileSync(new URL('../../supabase/operations/enable-withdrawal-dispatch.sql', import.meta.url), 'utf8')
      .replace('https://fjfutavsdlnernwtdsfu.supabase.co/functions/v1/entreprise-withdrawal/dispatch', 'http://127.0.0.1:9/local-test-only');
    assert.notEqual(sql(operations, { fail: true }).status, 0, 'Refus d’activation sans secret');
    const fakeSecret = 'L'.repeat(48);
    sql("select vault.create_secret(repeat('L',48),'senria_entreprise_withdrawal_dispatch_secret');");
    sql(operations);
    const job = JSON.parse(sql("select json_build_object('schedule',schedule,'active',active,'secret_in_command',position(repeat('L',48) in command)>0) from cron.job where jobname='senria-entreprise-withdrawal-receipts';"));
    assert.deepEqual(job, { schedule: '* * * * *', active: true, secret_in_command: false });
    assert.equal(sql("select has_function_privilege('anon','public.entreprise_withdrawal_dispatch_tick()','execute');"), 'f');
    assert.equal(sql("select has_function_privilege('authenticated','public.entreprise_withdrawal_health_tick()','execute');"), 'f');
    assert.equal(sql('select public.entreprise_withdrawal_dispatch_tick();'), '', 'Pas de requête HTTP à vide');
    const id = randomUUID();
    sql(`select public.entreprise_withdrawal_register('${id}','Test','Local','test@example.test','Aucun contrat : essai local',repeat('a',64));`);
    const queued = sql(`begin; select public.entreprise_withdrawal_dispatch_tick();
      select headers::text from net.http_request_queue where url='http://127.0.0.1:9/local-test-only' order by id desc limit 1; rollback;`).split('\n');
    const headers = JSON.parse(queued.at(-1));
    assert.ok(!JSON.stringify(headers).includes(fakeSecret));
    assert.deepEqual(headers, { 'Content-Type': 'application/json', ...createDispatchProof(fakeSecret, headers['X-Withdrawal-Dispatch-Timestamp']) });

    sql(`update public.entreprise_withdrawals set submitted_at=now()-interval '20 minutes' where id='${id}';
      select public.entreprise_withdrawal_health_tick(); select public.entreprise_withdrawal_health_tick();`);
    assert.equal(sql("select count(*) from public.system_events where event_type='senria.withdrawal.backlog';"), '1', 'Alerte dédupliquée');
    const event = JSON.parse(sql("select row_to_json(e) from public.system_events e where event_type='senria.withdrawal.backlog';"));
    assert.equal(event.severity, 'error'); assert.deepEqual(event.payload, { pending_count: 1 });
    assert.ok(!JSON.stringify(event).includes('test@example.test'));

    sql(`insert into public.entreprise_withdrawals
      (id, first_name,last_name,email,contract_details,submitted_at,receipt_text,email_from,merchant_email,email_status)
      select gen_random_uuid(),'Test','Local','volume@example.test','Fictif',now(),'Fictif','test@example.test','test@example.test','sent'
      from generate_series(1,30); select public.entreprise_withdrawal_health_tick();`);
    assert.equal(sql("select count(*) from public.system_events where event_type='senria.withdrawal.volume';"), '1');
  } finally { run(['docker', 'stop', '-t', '1', container]); }
});
