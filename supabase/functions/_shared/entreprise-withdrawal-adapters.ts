import { WithdrawalError, type Declaration, type WithdrawalRecord, type WithdrawalStore, type ReceiptMailer } from './entreprise-withdrawal.ts';

type Fetcher = typeof fetch;

export class SupabaseWithdrawalStore implements WithdrawalStore {
  private url: string;
  private serviceKey: string;
  private fetcher: Fetcher;
  constructor(url: string, serviceKey: string, fetcher: Fetcher = fetch) {
    this.url = url.replace(/\/$/, ''); this.serviceKey = serviceKey; this.fetcher = fetcher;
  }

  private async rpc<T>(name: string, body: Record<string, unknown>): Promise<T> {
    const response = await this.fetcher(`${this.url}/rest/v1/rpc/${name}`, {
      method: 'POST', headers: {
        apikey: this.serviceKey, Authorization: `Bearer ${this.serviceKey}`, 'Content-Type': 'application/json',
      }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: 'error',
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      if (error?.code === 'P0001' && ['withdrawal_conflict', 'withdrawal_rate_limited'].includes(error.message)) {
        throw new WithdrawalError(error.message);
      }
      throw new WithdrawalError('storage_unavailable');
    }
    return await response.json() as T;
  }

  register(d: Declaration, rateToken: string) {
    return this.rpc<WithdrawalRecord>('entreprise_withdrawal_register', {
      p_id: d.requestId, p_first_name: d.firstName, p_last_name: d.lastName,
      p_email: d.email, p_contract_details: d.contractDetails, p_rate_token: rateToken,
    });
  }
  claim(id: string | null) { return this.rpc<WithdrawalRecord | null>('entreprise_withdrawal_claim', { p_id: id }); }
  complete(id: string, lease: string, providerId: string) {
    return this.rpc<boolean>('entreprise_withdrawal_complete', { p_id: id, p_lease: lease, p_provider_id: providerId });
  }
  defer(id: string, lease: string, code: string) {
    return this.rpc<boolean>('entreprise_withdrawal_defer', { p_id: id, p_lease: lease, p_error_code: code });
  }
  acceptDispatch(ticket: string) {
    return this.rpc<boolean>('entreprise_withdrawal_dispatch_once', { p_ticket: ticket });
  }
}

export class ResendReceiptMailer implements ReceiptMailer {
  private apiKey: string;
  private fetcher: Fetcher;
  constructor(apiKey: string, fetcher: Fetcher = fetch) { this.apiKey = apiKey; this.fetcher = fetcher; }
  async send(record: WithdrawalRecord): Promise<string> {
    if (!this.apiKey) throw new WithdrawalError('mail_unavailable');
    const response = await this.fetcher('https://api.resend.com/emails', {
      method: 'POST', headers: {
        Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json',
        'Idempotency-Key': `entreprise-withdrawal/${record.id}/receipt-v1`,
      }, body: JSON.stringify({
        from: record.email_from, to: [record.email], reply_to: record.merchant_email,
        ...(record.email.toLowerCase() === record.merchant_email.toLowerCase() ? {} : { bcc: [record.merchant_email] }),
        subject: `Accusé de réception de votre rétractation — SE-RET-${record.id.toUpperCase()}`,
        text: record.receipt_text,
      }), signal: AbortSignal.timeout(8000), redirect: 'error',
    });
    if (!response.ok) throw new WithdrawalError(`mail_http_${response.status}`);
    const result = await response.json();
    if (typeof result?.id !== 'string' || !result.id) throw new WithdrawalError('mail_unavailable');
    return result.id;
  }
}
