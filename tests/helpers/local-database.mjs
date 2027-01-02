import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

export const rpcNames = {
  entreprise_withdrawal_register: ['p_id', 'p_first_name', 'p_last_name', 'p_email', 'p_contract_details', 'p_rate_token'],
  entreprise_withdrawal_claim: ['p_id'],
  entreprise_withdrawal_complete: ['p_id', 'p_lease', 'p_provider_id'],
  entreprise_withdrawal_defer: ['p_id', 'p_lease', 'p_error_code'],
  entreprise_withdrawal_dispatch_once: ['p_ticket'],
};
const literal = value => value === null ? 'null' : `'${String(value).replaceAll("'", "''")}'`;

export function startDatabase() {
  const container = `senria-withdrawal-local-${randomUUID().slice(0, 8)}`;
  const started = spawnSync('docker', ['run', '--rm', '-d', '--name', container,
    '-e', 'POSTGRES_PASSWORD=local-test-only', 'postgres:17-alpine'], { encoding: 'utf8' });
  if (started.status !== 0) throw new Error(started.stderr || 'Docker PostgreSQL indisponible');
  const stop = () => spawnSync('docker', ['stop', '-t', '1', container], { encoding: 'utf8' });
  const sql = (query, { role, fail = false } = {}) => {
    const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-X', '-q', '-A', '-t', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'], {
      encoding: 'utf8', input: (role ? `set role ${role};\n` : '') + query,
    });
    if (result.status !== 0 && !fail) throw new Error(result.stderr);
    return fail ? result : result.stdout.trim();
  };
  const readyBy = Date.now() + 15_000;
  let isReady = false;
  while (Date.now() < readyBy) {
    // Le serveur temporaire d'initialisation n'écoute pas en TCP.
    const ready = spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { encoding: 'utf8' });
    if (ready.status === 0) { isReady = true; break; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  try {
    if (!isReady) throw new Error('Démarrage PostgreSQL local trop long');
    sql('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    const migration = readFileSync(fileURLToPath(new URL('../../supabase/migrations/20270102110930_entreprise_withdrawals.sql', import.meta.url)), 'utf8');
    sql(migration);
  } catch (error) { stop(); throw error; }
  const rpc = (name, body) => {
    const params = rpcNames[name];
    if (!params || params.some(key => !Object.hasOwn(body, key))) throw new Error('RPC de test invalide');
    const output = sql(`select public.${name}(${params.map(key => literal(body[key])).join(',')});`, { role: 'service_role' });
    return output === '' ? null : output === 't' ? true : output === 'f' ? false : JSON.parse(output);
  };
  return { container, sql, rpc, stop };
}
