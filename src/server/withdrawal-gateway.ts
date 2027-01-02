import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { readJson, validateDeclaration, WithdrawalError } from '../../supabase/functions/_shared/entreprise-withdrawal.ts';

interface Options {
  secret: string;
  backendUrl: string;
  origins: ReadonlySet<string>;
  fetcher?: typeof fetch;
  now?: () => number;
  log?: (code: string) => void;
}

export function withdrawalNetwork(ip: string): string | null {
  const family = isIP(ip);
  if (family === 4) return `v4:${ip}`;
  if (family !== 6 || ip.includes('%')) return null;
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const halves = canonical.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const words = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  const numbers = words.map(word => parseInt(word, 16));
  if (numbers.slice(0, 5).every(value => value === 0) && numbers[5] === 65535) {
    return `v4:${numbers[6] >> 8}.${numbers[6] & 255}.${numbers[7] >> 8}.${numbers[7] & 255}`;
  }
  return `v6:${numbers.slice(0, 4).map(value => value.toString(16).padStart(4, '0')).join(':')}/64`;
}

export function createWithdrawalGateway(options: Options) {
  return async (request: Request, clientIp: string): Promise<Response> => {
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers });
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const origin = request.headers.get('origin') ?? '';
    if (!options.origins.has(origin)) return json({ error: 'origin_not_allowed' }, 403);
    const network = withdrawalNetwork(clientIp);
    if (options.secret.length < 32 || !network) {
      options.log?.('withdrawal_gateway_not_configured');
      return json({ error: 'service_unavailable' }, 503);
    }
    try {
      const declaration = validateDeclaration(await readJson(request));
      // L'adresse brute ne sort pas de ce serveur. Jeton différent chaque heure,
      // non réversible sans le secret ; les compteurs SQL expirent après deux heures.
      const hour = Math.floor((options.now?.() ?? Date.now()) / 3_600_000);
      const rateToken = createHmac('sha256', options.secret).update(`withdrawal-rate-v1|${hour}|${network}`).digest('hex');
      const response = await (options.fetcher ?? fetch)(options.backendUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin,
          'X-Withdrawal-Gateway-Secret': options.secret, 'X-Withdrawal-Rate-Token': rateToken },
        body: JSON.stringify({ ...declaration, confirmWithdrawal: true }),
        signal: AbortSignal.timeout(36_000), redirect: 'error',
      });
      const result = await response.json();
      if (response.ok && typeof result?.receiptText === 'string' && typeof result?.reference === 'string'
        && typeof result?.email === 'string' && typeof result?.submittedAt === 'string'
        && ['sent', 'pending'].includes(result?.acknowledgement)) {
        return json({ reference: result.reference, submittedAt: result.submittedAt, receiptText: result.receiptText,
          email: result.email, acknowledgement: result.acknowledgement }, response.status);
      }
      const errors: Record<number, string> = { 422: 'invalid_input', 413: 'body_too_large',
        415: 'invalid_content_type', 409: 'withdrawal_conflict', 429: 'withdrawal_rate_limited' };
      if (!errors[response.status]) options.log?.('withdrawal_backend_unavailable');
      return errors[response.status] ? json({ error: errors[response.status] }, response.status)
        : json({ error: 'service_unavailable' }, 503);
    } catch (error) {
      const statuses: Record<string, number> = { invalid_input: 422, invalid_content_type: 415, body_too_large: 413 };
      const code = error instanceof WithdrawalError ? error.code : '';
      if (!statuses[code]) options.log?.('withdrawal_gateway_unavailable');
      return json({ error: statuses[code] ? code : 'service_unavailable' }, statuses[code] ?? 503);
    }
  };
}
