import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createWithdrawalGateway, withdrawalNetwork } from '../src/server/withdrawal-gateway.ts';

const origin = 'https://entreprise.senria.app';
const secret = 'local-gateway-secret-at-least-32-characters';
const request = (extra = {}) => new Request('https://entreprise.senria.app/api/retractation', {
  method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json',
    'X-Withdrawal-Rate-Token': 'usurpé', 'X-Forwarded-For': '203.0.113.99' },
  body: JSON.stringify({ requestId: randomUUID(), firstName: 'Test', lastName: 'Local', email: 'test@example.test',
    contractDetails: 'Commande fictive', confirmWithdrawal: true, ...extra }),
});
test('passerelle : adresses IPv6 normalisées et regroupées par réseau /64', () => {
  assert.equal(withdrawalNetwork('2001:db8::1'), withdrawalNetwork('2001:0db8:0:0:abcd::2'));
  assert.notEqual(withdrawalNetwork('2001:db8::1'), withdrawalNetwork('2001:db8:1::1'));
  assert.equal(withdrawalNetwork('::ffff:192.0.2.1'), withdrawalNetwork('192.0.2.1'));
  assert.equal(withdrawalNetwork('::ffff:c000:201'), withdrawalNetwork('192.0.2.1'));
  assert.equal(withdrawalNetwork('not-an-ip'), null);
});
test('passerelle : jeton calculé côté serveur, rotation horaire et aucune IP transmise', async () => {
  const calls = []; let hour = 1;
  const gateway = createWithdrawalGateway({ secret, backendUrl: 'https://backend.example.test', origins: new Set([origin]),
    now: () => hour * 3_600_000, fetcher: async (url, init) => {
      calls.push(init); return Response.json({ reference: 'SE-RET-TEST', receiptText: 'Accusé', email: 'test@example.test',
        submittedAt: '2027-01-01', acknowledgement: 'sent', hiddenSecret: 'non transmissible' });
    } });
  const response = await gateway(request(), '192.0.2.1');
  assert.equal(response.status, 200); assert.equal(Object.hasOwn(await response.json(), 'hiddenSecret'), false);
  await gateway(request(), '192.0.2.1');
  assert.equal(calls[0].headers['X-Withdrawal-Rate-Token'], calls[1].headers['X-Withdrawal-Rate-Token']);
  assert.match(calls[0].headers['X-Withdrawal-Rate-Token'], /^[a-f0-9]{64}$/);
  assert.equal(calls[0].headers['X-Withdrawal-Gateway-Secret'], secret);
  assert.equal(JSON.stringify(calls[0]).includes('192.0.2.1'), false);
  assert.equal(JSON.stringify(calls[0]).includes('203.0.113.99'), false);
  hour++; await gateway(request(), '192.0.2.1');
  assert.notEqual(calls[0].headers['X-Withdrawal-Rate-Token'], calls[2].headers['X-Withdrawal-Rate-Token']);
  await gateway(request(), '192.0.2.2');
  assert.notEqual(calls[2].headers['X-Withdrawal-Rate-Token'], calls[3].headers['X-Withdrawal-Rate-Token']);
});
test('passerelle : configuration manquante, IP invalide et déclaration non confirmée bloquées', async () => {
  const options = { secret, backendUrl: 'https://backend.example.test', origins: new Set([origin]),
    fetcher: async () => { throw new Error('ne doit pas être appelé'); } };
  assert.equal((await createWithdrawalGateway({ ...options, secret: '' })(request(), '192.0.2.1')).status, 503);
  assert.equal((await createWithdrawalGateway(options)(request(), 'non fiable')).status, 503);
  assert.equal((await createWithdrawalGateway(options)(request({ confirmWithdrawal: false }), '192.0.2.1')).status, 422);
});
