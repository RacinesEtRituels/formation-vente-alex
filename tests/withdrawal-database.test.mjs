import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { startDatabase } from './helpers/local-database.mjs';

const db = startDatabase();
after(() => db.stop());
const register = (id = randomUUID(), email = `fictif-${randomUUID()}@example.test`, details = 'Séance achetée — test local', token = randomBytes(32).toString('hex')) =>
  db.rpc('entreprise_withdrawal_register', { p_id: id, p_first_name: 'Élodie', p_last_name: 'Test', p_email: email, p_contract_details: details, p_rate_token: token });
const claim = id => db.rpc('entreprise_withdrawal_claim', { p_id: id });
const complete = (row, lease = row.lease_token) => db.rpc('entreprise_withdrawal_complete', { p_id: row.id, p_lease: lease, p_provider_id: 'captured-local' });

test('SQL : accès public et utilisateur interdit, y compris les RPC', () => {
  for (const role of ['anon', 'authenticated']) {
    assert.notEqual(db.sql('select * from public.entreprise_withdrawals;', { role, fail: true }).status, 0);
    assert.notEqual(db.sql('select * from public.entreprise_withdrawal_rate_limits;', { role, fail: true }).status, 0);
    assert.notEqual(db.sql('select public.entreprise_withdrawal_claim(null);', { role, fail: true }).status, 0);
  }
  assert.equal(db.sql("select relrowsecurity from pg_class where oid='public.entreprise_withdrawals'::regclass;"), 't');
});

test('SQL : dépôt atomique et horodaté, même identifiant = même preuve ; conflit refusé', () => {
  const id = randomUUID(), email = 'idempotence@example.test', row = register(id, email);
  assert.equal(row.email_status, 'pending'); assert.equal(row.email_attempts, 0);
  assert.ok(Math.abs(Date.now() - Date.parse(row.submitted_at)) < 10000);
  assert.match(row.receipt_text, /Je vous notifie ma décision/);
  assert.match(row.receipt_text, /Horodatage UTC/); assert.ok(row.receipt_text.includes(id.toUpperCase()));
  assert.deepEqual(register(id, email), row);
  assert.throws(() => register(id, email, 'Autre prestation'), /withdrawal_conflict/);
  assert.equal(db.sql(`select count(*) from public.entreprise_withdrawals where id='${id}';`), '1');
});

test('SQL : un seul bail, reprise après expiration et ancienne confirmation rejetée', () => {
  const row = register(), first = claim(row.id);
  assert.equal(first.email_status, 'sending'); assert.equal(first.email_attempts, 1);
  assert.equal(claim(row.id), null); assert.equal(complete(first, randomUUID()), false);
  db.sql(`update public.entreprise_withdrawals set lease_until=now()-interval '1 second' where id='${row.id}';`);
  const retry = claim(row.id);
  assert.notEqual(retry.lease_token, first.lease_token); assert.equal(retry.email_attempts, 2);
  assert.equal(complete(first), false); assert.equal(complete(retry), true); assert.equal(claim(row.id), null);
});

test('SQL : panne e-mail reportée, reprise différée puis arrêt après huit essais', () => {
  const row = register(), claimed = claim(row.id);
  assert.equal(db.rpc('entreprise_withdrawal_defer', { p_id: row.id, p_lease: claimed.lease_token, p_error_code: 'mail_unavailable' }), true);
  assert.equal(claim(row.id), null);
  db.sql(`update public.entreprise_withdrawals set next_attempt_at=now()-interval '1 second' where id='${row.id}';`);
  const retry = claim(row.id); assert.equal(retry.email_attempts, 2);
  db.sql(`update public.entreprise_withdrawals set email_attempts=8, lease_until=now()-interval '1 second' where id='${row.id}';`);
  assert.equal(claim(row.id), null);
  assert.equal(db.sql(`select email_status from public.entreprise_withdrawals where id='${row.id}';`), 'attention');
});

test('SQL : après 23 heures, vérification humaine au lieu de risquer un double e-mail', () => {
  const row = register();
  db.sql(`update public.entreprise_withdrawals set first_attempt_at=now()-interval '24 hours' where id='${row.id}';`);
  assert.equal(claim(row.id), null);
  assert.equal(db.sql(`select last_error_code from public.entreprise_withdrawals where id='${row.id}';`), 'delivery_check_required');
});

test('SQL : refus définitif du fournisseur signalé dès le premier essai', () => {
  const row = register(), claimed = claim(row.id);
  assert.equal(db.rpc('entreprise_withdrawal_defer', { p_id: row.id, p_lease: claimed.lease_token, p_error_code: 'mail_http_422' }), true);
  assert.equal(claim(row.id), null);
  assert.equal(db.sql(`select email_status from public.entreprise_withdrawals where id='${row.id}';`), 'attention');
});

test('SQL : priorité à la déclaration ancienne du même destinataire', () => {
  const older = register(randomUUID(), 'priorite@example.test');
  const newer = register(randomUUID(), 'priorite@example.test');
  assert.equal(claim(newer.id), null);
  const sending = claim(older.id);
  assert.equal(claim(newer.id), null);
  db.sql(`update public.entreprise_withdrawals set lease_until=now()-interval '1 second' where id='${older.id}';`);
  assert.equal(claim(newer.id), null);
  const retry = claim(older.id);
  assert.notEqual(retry.lease_token, sending.lease_token);
  assert.equal(complete(retry), true);
  assert.ok(claim(newer.id));
});

test('SQL : autorisation de reprise utilisable une seule fois et réservée au serveur', () => {
  const token = randomBytes(32).toString('hex');
  assert.equal(db.rpc('entreprise_withdrawal_dispatch_once', { p_ticket: token }), true);
  assert.equal(db.rpc('entreprise_withdrawal_dispatch_once', { p_ticket: token }), false);
  assert.equal(db.rpc('entreprise_withdrawal_dispatch_once', { p_ticket: 'invalide' }), false);
  assert.notEqual(db.sql(`select public.entreprise_withdrawal_dispatch_once('${token}');`, { role: 'anon', fail: true }).status, 0);
});

test('SQL : limitation des e-mails par destinataire sans perdre ses déclarations', () => {
  const rows = Array.from({ length: 4 }, () => register(randomUUID(), 'limite@example.test'));
  for (const row of rows.slice(0, 3)) assert.equal(complete(claim(row.id)), true);
  assert.equal(claim(rows[3].id), null);
  assert.equal(db.sql("select count(*) from public.entreprise_withdrawals where email='limite@example.test';"), '4');
  db.sql("update public.entreprise_withdrawals set email_sent_at=now()-interval '61 minutes' where email='limite@example.test' and email_status='sent';");
  assert.ok(claim(rows[3].id));
});

test('SQL : limite par jeton réseau, autres clients et reprises acceptés, purge des compteurs', () => {
  const token = randomBytes(32).toString('hex'), row = register(randomUUID(), 'idempotence-limite@example.test', 'Fictif', token);
  for (let index = 0; index < 9; index++) register(randomUUID(), `limite-${index}@example.test`, 'Fictif', token);
  assert.throws(() => register(randomUUID(), 'trop@example.test', 'Fictif', token), /withdrawal_rate_limited/);
  assert.ok(register());
  assert.deepEqual(register(row.id, row.email, 'Fictif', token), row);
  db.sql(`update public.entreprise_withdrawal_rate_limits set created_at=now()-interval '3 hours' where token='${token}';`);
  register();
  assert.equal(db.sql(`select count(*) from public.entreprise_withdrawal_rate_limits where token='${token}';`), '0');
});
