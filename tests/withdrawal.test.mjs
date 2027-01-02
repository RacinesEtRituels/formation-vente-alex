import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createWithdrawalHandler, createDispatchProof, validateDeclaration, WithdrawalError } from '../supabase/functions/_shared/entreprise-withdrawal.ts';
import { ResendReceiptMailer, SupabaseWithdrawalStore } from '../supabase/functions/_shared/entreprise-withdrawal-adapters.ts';

const origin = 'https://entreprise.senria.app';
const dispatchSecret = 'local-dispatch-secret-at-least-32-characters';
let dispatchSequence = 0;
const proof = () => createDispatchProof(dispatchSecret, String(Math.floor(Date.now() / 1000) - dispatchSequence++));
const declaration = () => ({ requestId: randomUUID(), firstName: 'Élodie', lastName: 'Test',
  email: 'Client@EXAMPLE.TEST', contractDetails: 'Séance du 01/01/2027 — commande fictive', confirmWithdrawal: true });
function fixture() {
  const rows = new Map(), events = [], logs = [], tickets = new Set();
  let mailFails = false, trackingFails = false;
  const store = {
    async register(d) {
      events.push('register');
      const previous = rows.get(d.requestId);
      if (previous) {
        if (previous.contract_details !== d.contractDetails) throw new WithdrawalError('withdrawal_conflict');
        return { ...previous };
      }
      const row = { id: d.requestId, first_name: d.firstName, last_name: d.lastName, email: d.email,
        contract_details: d.contractDetails, submitted_at: '2027-01-01T22:00:00Z', receipt_text: 'Déclaration complète et datée',
        email_from: 'Senria <contact@senria.app>', merchant_email: 'contact@senria.app', email_status: 'pending', lease_token: null };
      rows.set(row.id, row); return { ...row };
    },
    async claim(id) {
      events.push('claim');
      const row = id ? rows.get(id) : [...rows.values()].find(r => r.email_status === 'pending');
      if (!row || row.email_status !== 'pending') return null;
      row.email_status = 'sending'; row.lease_token = randomUUID(); return { ...row };
    },
    async complete(id, lease) {
      events.push('complete'); if (trackingFails) throw new Error('Détail privé à ne jamais afficher');
      const row = rows.get(id); assert.equal(row.lease_token, lease); row.email_status = 'sent'; return true;
    },
    async defer(id) { events.push('defer'); rows.get(id).email_status = 'pending'; return true; },
    async acceptDispatch(ticket) { if (tickets.has(ticket)) return false; tickets.add(ticket); return true; },
  };
  const mailer = { async send() { events.push('send'); if (mailFails) throw new Error('secret-mail-provider'); return 'local-message'; } };
  const handler = createWithdrawalHandler({ store, mailer, origins: new Set([origin]), dispatchSecret,
    gatewaySecret: 'local-gateway-secret-at-least-32-characters',
    secretMatches: (a, b) => a === b, log: code => logs.push(code) });
  const post = (body, extra = {}) => handler(new Request('https://api.example.test/entreprise-withdrawal', {
    method: 'POST', headers: { origin, 'content-type': 'application/json',
      'x-withdrawal-gateway-secret': 'local-gateway-secret-at-least-32-characters',
      'x-withdrawal-rate-token': 'a'.repeat(64), ...extra }, body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
  return { rows, events, logs, tickets, store, handler, post, failMail: value => mailFails = value, failTracking: () => trackingFails = true };
}

test('validation : confirmation obligatoire, limites, contrôles et normalisation', () => {
  const d = declaration();
  assert.equal(validateDeclaration(d).email, 'Client@example.test');
  assert.equal(validateDeclaration({ ...d, firstName: ' E\u0301lodie ', contractDetails: ' A\r\nB ' }).firstName, 'Élodie');
  assert.equal(validateDeclaration({ ...d, contractDetails: ' A\r\nB ' }).contractDetails, 'A\nB');
  for (const patch of [{ confirmWithdrawal: false }, { requestId: '1' }, { firstName: '\nAlex' },
    { email: 'a@example.test\r\nBcc:x@evil.test' }, { email: 'a@@b.test' }, { contractDetails: ' ' },
    { email: 'a@.b' }, { email: 'a@b..c' }, { email: '.a@b.test' }, { email: 'a'.repeat(65)+'@example.test' },
    { email: 'a'.repeat(64)+'@'+Array(3).fill('é'.repeat(57)).join('.')+'.test' },
    { contractDetails: 'x'.repeat(2001) }, { lastName: 'x'.repeat(121) }]) {
    assert.throws(() => validateDeclaration({ ...d, ...patch }), WithdrawalError);
  }
  assert.equal(Object.hasOwn(validateDeclaration({ ...d, submittedAt: '1900', refund: true }), 'submittedAt'), false);
});

test('origine, prévol et données malformées : aucun dépôt ni e-mail', async () => {
  const f = fixture();
  assert.equal((await f.post(declaration(), { origin: 'https://evil.example' })).status, 403);
  assert.equal((await f.post(declaration(), { 'x-withdrawal-gateway-secret': '' })).status, 401);
  assert.equal((await f.post(declaration(), { 'x-withdrawal-rate-token': 'usurpé' })).status, 403);
  const preflight = await f.handler(new Request('https://api.example.test/entreprise-withdrawal', { method: 'OPTIONS', headers: { origin } }));
  assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal((await f.post('{')).status, 422);
  assert.equal((await f.post(declaration(), { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await f.post('x'.repeat(17000))).status, 413);
  assert.equal((await f.post({ ...declaration(), confirmWithdrawal: false })).status, 422);
  assert.deepEqual(f.events, []);
});

test('dépôt avant envoi ; réponse minimale, horodatée ; reprise sans deuxième envoi', async () => {
  const f = fixture(), d = declaration();
  const response = await f.post(d), body = await response.json();
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(f.events, ['register', 'claim', 'send', 'complete']);
  assert.deepEqual(Object.keys(body).sort(), ['acknowledgement', 'email', 'receiptText', 'reference', 'submittedAt']);
  assert.equal(body.reference, `SE-RET-${d.requestId.toUpperCase()}`);
  assert.equal(body.acknowledgement, 'sent');
  const replay = await (await f.post(d)).json(); assert.deepEqual(replay, body);
  assert.equal(f.events.filter(e => e === 'send').length, 1);
  assert.equal((await f.post({ ...d, contractDetails: 'Autre contrat' })).status, 409);
});

test('requête trop grande : le refus 413 reste explicite si le flux refuse son annulation', async () => {
  const f = fixture();
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(17000)); },
    cancel() { throw new Error('détail privé de transport'); } });
  const response = await f.handler(new Request('https://api.example.test/entreprise-withdrawal', {
    method: 'POST', headers: { origin, 'content-type': 'application/json',
      'x-withdrawal-gateway-secret': 'local-gateway-secret-at-least-32-characters',
      'x-withdrawal-rate-token': 'a'.repeat(64) }, body: stream, duplex: 'half',
  }));
  assert.equal(response.status, 413); assert.deepEqual(f.events, []); assert.deepEqual(f.logs, []);
});

test('stockage indisponible : pas de faux accusé, pas de tentative d’envoi, pas de fuite', async () => {
  const f = fixture(); f.store.register = async () => { throw new Error('secret-database client@example.test'); };
  const response = await f.post(declaration());
  assert.equal(response.status, 503); assert.deepEqual(await response.json(), { error: 'service_unavailable' });
  assert.deepEqual(f.events, []); assert.deepEqual(f.logs, ['withdrawal_registration_unavailable']);
});

test('panne e-mail : dépôt conservé et accusé disponible ; reprise protégée', async () => {
  const f = fixture(), d = declaration(); f.failMail(true);
  const response = await f.post(d), receipt = await response.json();
  assert.equal(response.status, 202); assert.equal(receipt.acknowledgement, 'pending');
  assert.ok(receipt.receiptText); assert.equal(f.rows.size, 1);
  const dispatch = headers => f.handler(new Request('https://api.example.test/entreprise-withdrawal/dispatch', {
    method: 'POST', headers,
  }));
  assert.equal((await dispatch({ 'x-withdrawal-dispatch-secret': 'wrong' })).status, 401);
  f.failMail(false);
  assert.deepEqual(await (await dispatch(proof())).json(), { claimed: 1, sent: 1 });
  assert.equal((await (await f.post(d)).json()).acknowledgement, 'sent');
});

test('acceptation fournisseur puis panne de suivi : le bail reste réservé', async () => {
  const f = fixture(); f.failTracking();
  const result = await (await f.post(declaration())).json();
  assert.equal(result.acknowledgement, 'pending');
  assert.equal([...f.rows.values()][0].email_status, 'sending');
  assert.equal(f.events.includes('defer'), false); assert.deepEqual(f.logs, ['withdrawal_receipt_pending']);
});

test('reprise : au plus trois dossiers distincts par appel et aucun double envoi', async () => {
  const f = fixture();
  for (let index = 0; index < 4; index++) await f.store.register(validateDeclaration(declaration()));
  const dispatch = () => f.handler(new Request('https://api.example.test/entreprise-withdrawal/dispatch', {
    method: 'POST', headers: proof(),
  }));
  assert.deepEqual(await (await dispatch()).json(), { claimed: 3, sent: 3 });
  assert.equal([...f.rows.values()].filter(row => row.email_status === 'pending').length, 1);
  assert.deepEqual(await (await dispatch()).json(), { claimed: 1, sent: 1 });
  assert.deepEqual(await (await dispatch()).json(), { claimed: 0, sent: 0 });
  assert.equal(f.events.filter(event => event === 'send').length, 4);
});

test('reprise : un échec partiel attend la fin des autres envois et conserve leurs résultats', async () => {
  const f = fixture();
  for (let index = 0; index < 3; index++) await f.store.register(validateDeclaration(declaration()));
  const failingId = [...f.rows.keys()][0];
  const original = f.store.complete;
  f.store.complete = async (...args) => {
    if (args[0] === failingId) throw new Error('suivi indisponible');
    await new Promise(resolve => setTimeout(resolve, 15));
    return original(...args);
  };
  const result = await f.handler(new Request('https://api.example.test/entreprise-withdrawal/dispatch', { method: 'POST', headers: proof() }));
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { claimed: 2, sent: 2, failed: 1 });
  assert.equal([...f.rows.values()].filter(row => row.email_status === 'sent').length, 2);
  assert.equal(f.rows.get(failingId).email_status, 'sending');
  assert.deepEqual(f.logs, ['withdrawal_dispatch_partial_failure']);
});

test('reprise : signature courte, refus du secret brut et d’une autorisation expirée ou rejouée', async () => {
  const f = fixture();
  const dispatch = headers => f.handler(new Request('https://api.example.test/entreprise-withdrawal/dispatch', { method: 'POST', headers }));
  assert.equal((await dispatch({ 'x-withdrawal-dispatch-secret': dispatchSecret })).status, 401);
  assert.equal((await dispatch(createDispatchProof(dispatchSecret, String(Math.floor(Date.now() / 1000) - 120)))).status, 401);
  assert.equal((await dispatch(createDispatchProof(dispatchSecret, String(Math.floor(Date.now() / 1000) + 60)))).status, 401);
  assert.equal((await dispatch({ ...proof(), 'X-Withdrawal-Dispatch-Signature': '0'.repeat(64) })).status, 401);
  const fresh = proof();
  assert.equal((await dispatch(fresh)).status, 200);
  assert.equal(f.tickets.size, 1);
  await f.store.register(validateDeclaration(declaration()));
  assert.deepEqual(await (await dispatch(fresh)).json(), { claimed: 0, sent: 0 });
  assert.equal(f.events.includes('send'), false);
});

test('adaptateur e-mail : copie intégrale, destinataires isolés et clé stable aux reprises', async () => {
  const calls = [];
  const mailer = new ResendReceiptMailer('test-key', async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) }); return Response.json({ id: 'captured' });
  });
  const row = { id: randomUUID(), email: 'client@example.test', merchant_email: 'contact@senria.app',
    email_from: 'Senria <contact@senria.app>', receipt_text: 'Texte daté\n<script>exemple client</script>' };
  await mailer.send(row); await mailer.send(row);
  assert.equal(calls[0].init.headers['Idempotency-Key'], calls[1].init.headers['Idempotency-Key']);
  assert.deepEqual(calls[0].body.to, ['client@example.test']); assert.deepEqual(calls[0].body.bcc, ['contact@senria.app']);
  assert.equal(calls[0].body.text, row.receipt_text); assert.equal(Object.hasOwn(calls[0].body, 'html'), false);
  assert.equal(calls[0].init.redirect, 'error');
  const unavailable = new ResendReceiptMailer('', async () => { throw new Error('ne doit pas être appelé'); });
  await assert.rejects(() => unavailable.send(row), WithdrawalError);
});

test('adaptateur stockage : clé serveur seulement en en-tête ; erreurs internes masquées', async () => {
  const d = validateDeclaration(declaration()), calls = [];
  const adapter = new SupabaseWithdrawalStore('https://db.example.test/', 'server-key', async (url, init) => {
    calls.push({ url, init }); return Response.json({ code: 'P0001', message: 'withdrawal_rate_limited' }, { status: 400 });
  });
  await assert.rejects(() => adapter.register(d, 'a'.repeat(64)), error => error.code === 'withdrawal_rate_limited');
  assert.equal(calls[0].url, 'https://db.example.test/rest/v1/rpc/entreprise_withdrawal_register');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer server-key');
  assert.equal(calls[0].init.body.includes('server-key'), false);
});
