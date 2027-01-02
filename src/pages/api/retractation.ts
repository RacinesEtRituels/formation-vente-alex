import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { createWithdrawalGateway } from '../../server/withdrawal-gateway';

export const prerender = false;
export const POST: APIRoute = ({ request }) => {
  const gateway = createWithdrawalGateway({
    secret: getSecret('WITHDRAWAL_GATEWAY_SECRET') ?? '',
    backendUrl: 'https://fjfutavsdlnernwtdsfu.supabase.co/functions/v1/entreprise-withdrawal',
    origins: new Set(['https://entreprise.senria.app', 'https://formation-vente-alex.vercel.app']),
    log: code => console.error(`[withdrawal-gateway] ${code}`),
  });
  // Sur Vercel uniquement : en-tête réécrit par l'hébergeur, pas celui fourni par
  // un éventuel proxy externe. Ne pas utiliser le premier X-Forwarded-For reçu.
  const ip = request.headers.get('x-vercel-forwarded-for')?.trim() ?? '';
  return gateway(request, ip);
};
