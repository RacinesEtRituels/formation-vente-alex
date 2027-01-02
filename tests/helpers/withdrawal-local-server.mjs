// Capture locale uniquement. Ce serveur ne charge aucune clé ou donnée de production.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { startDatabase, rpcNames } from './local-database.mjs';
import { createWithdrawalHandler } from '../../supabase/functions/_shared/entreprise-withdrawal.ts';
import { SupabaseWithdrawalStore, ResendReceiptMailer } from '../../supabase/functions/_shared/entreprise-withdrawal-adapters.ts';
import { createWithdrawalGateway } from '../../src/server/withdrawal-gateway.ts';

const database = startDatabase();
const output = resolve('.withdrawal-local-test');
mkdirSync(output, { recursive: true });
const messages = new Map();
let mailFailure = false;
let conflictNext = false;
const saveMessages = () => {
  writeFileSync(`${output}/outbox.tmp`, JSON.stringify([...messages.values()], null, 2));
  renameSync(`${output}/outbox.tmp`, `${output}/outbox.json`);
};
saveMessages();

const readBody = async request => {
  const chunks = []; let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 20_000) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};
const send = (response, status, body) => {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
};

const rpcServer = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1:8789');
    if (url.pathname === '/rest/v1/senria_offres') return send(response, 200, []);
    if (request.method !== 'POST' || request.headers.apikey !== 'local-service-key-not-production') return send(response, 403, {});
    const name = url.pathname.split('/').pop();
    if (!Object.hasOwn(rpcNames, name)) return send(response, 404, {});
    const result = database.rpc(name, JSON.parse(await readBody(request)));
    return send(response, 200, result);
  } catch (error) {
    const code = error.message.includes('withdrawal_conflict') ? 'withdrawal_conflict'
      : error.message.includes('withdrawal_rate_limited') ? 'withdrawal_rate_limited' : 'local_storage_error';
    return send(response, 400, { code: 'P0001', message: code });
  }
});

const localFetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith('http://127.0.0.1:8789/rest/v1/rpc/')) return fetch(input, init);
  if (url !== 'https://api.resend.com/emails') throw new Error('Toute autre sortie réseau est interdite dans ce test');
  if (mailFailure) return new Response('{}', { status: 503 });
  const key = new Headers(init.headers).get('Idempotency-Key');
  const body = JSON.parse(init.body);
  const existing = messages.get(key);
  if (existing && JSON.stringify(existing.message) !== JSON.stringify(body)) return new Response('{}', { status: 409 });
  if (!existing) { messages.set(key, { id: crypto.randomUUID(), message: body }); saveMessages(); }
  return Response.json({ id: messages.get(key).id });
};
const store = new SupabaseWithdrawalStore('http://127.0.0.1:8789', 'local-service-key-not-production', localFetch);
const handler = createWithdrawalHandler({
  store, mailer: new ResendReceiptMailer('local-mail-key-not-production', localFetch),
  origins: new Set(['http://127.0.0.1:4327', 'http://localhost:4327']),
  dispatchSecret: 'local-dispatch-secret-at-least-32-characters',
  gatewaySecret: 'local-gateway-secret-at-least-32-characters',
  secretMatches: (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b)),
});
const localOrigins = new Set(['http://127.0.0.1:4327', 'http://localhost:4327']);
const gateway = createWithdrawalGateway({
  secret: 'local-gateway-secret-at-least-32-characters', backendUrl: 'https://local-backend.invalid/entreprise-withdrawal',
  origins: localOrigins, fetcher: async (url, init) => {
    if (url !== 'https://local-backend.invalid/entreprise-withdrawal') throw new Error('Sortie réseau interdite');
    return handler(new Request(url, init));
  },
});

const server = createServer(async (request, response) => {
  try {
    if (request.url.startsWith('/__test/') && request.method === 'POST'
      && ((request.headers.origin && !localOrigins.has(request.headers.origin))
        || request.headers['content-type']?.split(';')[0] !== 'application/json')) {
      return send(response, 403, { error: 'local_test_control_denied' });
    }
    if (request.url === '/__test/health') return send(response, 200, { mode: 'local-test', database: 'PostgreSQL 17', capturedEmails: messages.size });
    if (request.url === '/__test/state') return send(response, 200, {
      records: Number(database.sql('select count(*) from public.entreprise_withdrawals;')),
      capturedEmails: messages.size,
    });
    if (request.url === '/__test/mail-failure' && request.method === 'POST') {
      mailFailure = (JSON.parse(await readBody(request))).enabled === true;
      return send(response, 200, { enabled: mailFailure });
    }
    if (request.url === '/__test/conflict-next' && request.method === 'POST') {
      conflictNext = true; return send(response, 200, { enabled: true });
    }
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await readBody(request);
    const origin = request.headers.origin ?? '';
    if (request.method === 'OPTIONS' && localOrigins.has(origin)) {
      response.writeHead(204, { 'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' });
      return response.end();
    }
    const webRequest = new Request(`http://127.0.0.1:8788${request.url}`, {
      method: request.method, headers: request.headers, body,
    });
    if (conflictNext && request.method === 'POST' && !request.url.endsWith('/dispatch')) {
      conflictNext = false;
      response.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        ...(localOrigins.has(origin) ? { 'Access-Control-Allow-Origin': origin } : {}) });
      return response.end(JSON.stringify({ error: 'withdrawal_conflict' }));
    }
    const result = request.url.endsWith('/dispatch') ? await handler(webRequest) : await gateway(webRequest, '127.0.0.1');
    const headers = Object.fromEntries(result.headers);
    if (localOrigins.has(origin)) headers['access-control-allow-origin'] = origin;
    response.writeHead(result.status, headers);
    response.end(await result.text());
  } catch { send(response, 500, { error: 'local_test_error' }); }
});
rpcServer.listen(8789, '127.0.0.1');
server.listen(8788, '127.0.0.1', () => console.log('Serveur de test local : http://127.0.0.1:8788 — PostgreSQL local et e-mails capturés'));
let stopping = false;
const shutdown = () => {
  if (stopping) return; stopping = true;
  server.close(); rpcServer.close(); database.stop(); process.exit(0);
};
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
