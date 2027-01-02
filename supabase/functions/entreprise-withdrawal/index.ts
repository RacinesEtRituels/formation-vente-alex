import { timingSafeEqual } from 'node:crypto';
import { createWithdrawalHandler } from '../_shared/entreprise-withdrawal.ts';
import { SupabaseWithdrawalStore, ResendReceiptMailer } from '../_shared/entreprise-withdrawal-adapters.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const handler = createWithdrawalHandler({
  store: new SupabaseWithdrawalStore(url, serviceKey),
  mailer: new ResendReceiptMailer(Deno.env.get('RESEND_API_KEY') ?? ''),
  origins: new Set(['https://entreprise.senria.app', 'https://formation-vente-alex.vercel.app']),
  dispatchSecret: Deno.env.get('WITHDRAWAL_DISPATCH_SECRET') ?? '',
  gatewaySecret: Deno.env.get('WITHDRAWAL_GATEWAY_SECRET') ?? '',
  secretMatches: (supplied, expected) => {
    const a = new TextEncoder().encode(supplied), b = new TextEncoder().encode(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  },
  log: (code) => console.error(`[entreprise-withdrawal] ${code}`),
});

Deno.serve((request) => {
  if (!url || !serviceKey) return new Response(JSON.stringify({ error: 'service_unavailable' }), {
    status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
  return handler(request);
});
