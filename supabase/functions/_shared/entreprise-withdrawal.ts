import { createHmac } from 'node:crypto';
import { domainToASCII } from 'node:url';

export interface Declaration {
  requestId: string;
  firstName: string;
  lastName: string;
  email: string;
  contractDetails: string;
}

export interface WithdrawalRecord {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  contract_details: string;
  submitted_at: string;
  receipt_text: string;
  email_from: string;
  merchant_email: string;
  email_status: 'pending' | 'sending' | 'sent' | 'attention';
  lease_token: string | null;
}

export interface WithdrawalStore {
  register(declaration: Declaration, rateToken: string): Promise<WithdrawalRecord>;
  claim(id: string | null): Promise<WithdrawalRecord | null>;
  complete(id: string, lease: string, providerId: string): Promise<boolean>;
  defer(id: string, lease: string, code: string): Promise<boolean>;
  acceptDispatch(ticket: string): Promise<boolean>;
}

export interface ReceiptMailer { send(record: WithdrawalRecord): Promise<string> }

export function createDispatchProof(secret: string, timestamp = String(Math.floor(Date.now() / 1000))) {
  return { 'X-Withdrawal-Dispatch-Timestamp': timestamp,
    'X-Withdrawal-Dispatch-Signature': createHmac('sha256', secret).update(`withdrawal-dispatch-v1|${timestamp}`).digest('hex') };
}

export class WithdrawalError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/u;
const LINE_CONTROLS = /[\u0000-\u001f\u007f]/u;
const TEXT_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const MAX_BYTES = 16_384;

export function validateDeclaration(input: unknown): Declaration {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new WithdrawalError('invalid_input');
  const body = input as Record<string, unknown>;
  if (body.confirmWithdrawal !== true) {
    throw new WithdrawalError('invalid_input');
  }
  const line = (value: unknown, maximum: number) => {
    if (typeof value !== 'string' || LINE_CONTROLS.test(value)) throw new WithdrawalError('invalid_input');
    const clean = value.normalize('NFC').trim();
    if (!clean || clean.length > maximum) throw new WithdrawalError('invalid_input');
    return clean;
  };
  const requestId = line(body.requestId, 36).toLowerCase();
  if (!UUID.test(requestId)) throw new WithdrawalError('invalid_input');
  const firstName = line(body.firstName, 120);
  const lastName = line(body.lastName, 120);
  const emailInput = line(body.email, 254);
  if (!EMAIL.test(emailInput)) throw new WithdrawalError('invalid_input');
  const [local, domain] = emailInput.split('@');
  const asciiDomain = domainToASCII(domain).toLowerCase();
  if (new TextEncoder().encode(local).length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')
    || asciiDomain.length > 253 || asciiDomain.split('.').length < 2
    || !asciiDomain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new WithdrawalError('invalid_input');
  }
  const email = `${local}@${asciiDomain}`;
  if (email.length > 254) throw new WithdrawalError('invalid_input');
  if (typeof body.contractDetails !== 'string') throw new WithdrawalError('invalid_input');
  const contractDetails = body.contractDetails.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (!contractDetails || contractDetails.length > 2000 || TEXT_CONTROLS.test(contractDetails)) {
    throw new WithdrawalError('invalid_input');
  }
  return { requestId, firstName, lastName, email, contractDetails };
}

export async function readJson(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new WithdrawalError('invalid_content_type');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new WithdrawalError('invalid_input');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) { await reader.cancel().catch(() => {}); throw new WithdrawalError('body_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new WithdrawalError('invalid_input'); }
}

async function dispatchOne(store: WithdrawalStore, mailer: ReceiptMailer, id: string | null) {
  const claimed = await store.claim(id);
  if (!claimed?.lease_token) return { claimed: false, sent: false };
  let providerId: string;
  try { providerId = await mailer.send(claimed); }
  catch (error) {
    const code = error instanceof WithdrawalError && /^mail_http_[45]\d{2}$/.test(error.code) ? error.code : 'mail_unavailable';
    await store.defer(claimed.id, claimed.lease_token, code);
    return { claimed: true, sent: false };
  }
  // Une panne de suivi après acceptation ne remet pas le message en file sans bail :
  // son expiration permet une reprise avec la même clé d'idempotence fournisseur.
  const recorded = await store.complete(claimed.id, claimed.lease_token, providerId);
  return { claimed: true, sent: recorded };
}

interface HandlerOptions {
  store: WithdrawalStore;
  mailer: ReceiptMailer;
  origins: ReadonlySet<string>;
  dispatchSecret: string;
  gatewaySecret: string;
  secretMatches: (supplied: string, expected: string) => boolean;
  log?: (code: string) => void;
}

export function createWithdrawalHandler(options: HandlerOptions) {
  const { store, mailer, origins } = options;
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('origin') ?? '';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Vary': 'Origin',
    };
    if (origins.has(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'content-type';
    }
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
    const path = new URL(request.url).pathname.replace(/\/$/, '');
    const isDispatch = path.endsWith('/dispatch');
    if (isDispatch) {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      if (options.dispatchSecret.length < 32) return json({ error: 'service_unavailable' }, 503);
      const timestamp = request.headers.get('x-withdrawal-dispatch-timestamp') ?? '';
      const signature = request.headers.get('x-withdrawal-dispatch-signature') ?? '';
      const age = Date.now() - Number(timestamp) * 1000;
      if (!/^\d{10,12}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)
        || age < -5000 || age > 90_000
        || !options.secretMatches(signature, createDispatchProof(options.dispatchSecret, timestamp)['X-Withdrawal-Dispatch-Signature'])) {
        return json({ error: 'unauthorized' }, 401);
      }
      try {
        // L'autorisation courte ne permet qu'un seul lot, même si sa copie est rejouée.
        if (!await store.acceptDispatch(signature)) return json({ claimed: 0, sent: 0 });
        // Trois traitements en parallèle : chacun est protégé par son bail SQL.
        // 3 appels réseau séquentiels de 8 s par traitement, sous les 45 s du cron.
        const results = await Promise.allSettled(Array.from({ length: 3 }, () => dispatchOne(store, mailer, null)));
        const completed = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
        const failed = results.filter(result => result.status === 'rejected').length;
        if (failed) options.log?.('withdrawal_dispatch_partial_failure');
        return json({ claimed: completed.filter(result => result.claimed).length,
          sent: completed.filter(result => result.sent).length, ...(failed ? { failed } : {}) }, failed ? 503 : 200);
      } catch { options.log?.('withdrawal_dispatch_unavailable'); return json({ error: 'service_unavailable' }, 503); }
    }
    if (path !== '' && !path.endsWith('/entreprise-withdrawal')) return json({ error: 'not_found' }, 404);
    if (!origins.has(origin)) return json({ error: 'origin_not_allowed' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    // Seul le serveur du site peut transmettre un dépôt et son quota réseau.
    // Origin reste une protection navigateur complémentaire, pas une authentification.
    if (options.gatewaySecret.length < 32) return json({ error: 'service_unavailable' }, 503);
    if (!options.secretMatches(request.headers.get('x-withdrawal-gateway-secret') ?? '', options.gatewaySecret)) {
      return json({ error: 'unauthorized' }, 401);
    }
    const rateToken = request.headers.get('x-withdrawal-rate-token') ?? '';
    if (!/^[a-f0-9]{64}$/.test(rateToken)) return json({ error: 'invalid_gateway' }, 403);

    let record: WithdrawalRecord;
    try { record = await store.register(validateDeclaration(await readJson(request)), rateToken); }
    catch (error) {
      const code = error instanceof WithdrawalError ? error.code : 'storage_unavailable';
      const statuses: Record<string, number> = {
        invalid_input: 422, invalid_content_type: 415, body_too_large: 413,
        withdrawal_conflict: 409, withdrawal_rate_limited: 429,
      };
      if (!statuses[code]) options.log?.('withdrawal_registration_unavailable');
      return json({ error: statuses[code] ? code : 'service_unavailable' }, statuses[code] ?? 503);
    }
    let sent = record.email_status === 'sent';
    if (!sent) {
      try { sent = (await dispatchOne(store, mailer, record.id)).sent; }
      catch { options.log?.('withdrawal_receipt_pending'); }
    }
    // Jamais de données recherchées dans les achats, ni de décision d'éligibilité.
    return json({
      reference: `SE-RET-${record.id.toUpperCase()}`,
      submittedAt: record.submitted_at,
      receiptText: record.receipt_text,
      email: record.email,
      acknowledgement: sent ? 'sent' : 'pending',
    }, sent ? 200 : 202);
  };
}
