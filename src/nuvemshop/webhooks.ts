import { config } from '../config.js';
import type { NuvemshopClient } from './client.js';

/** Webhooks de negócio registrados via API em cada instalação. */
export const BUSINESS_EVENTS = ['order/created', 'order/paid', 'order/cancelled', 'customer/updated', 'app/uninstalled'];

/**
 * Webhooks de privacidade (LGPD): obrigatórios, configurados no Portal de Parceiros (não via API).
 * A documentação de nov/2026 os nomeia app/store_redact, customer/redact e customers/data_request;
 * versões antigas usavam store/redact e customers/redact. Aceitamos os dois.
 */
export const PRIVACY_EVENT_ALIASES: Record<string, 'store_redact' | 'customer_redact' | 'data_request'> = {
  'app/store_redact': 'store_redact',
  'store/redact': 'store_redact',
  'customer/redact': 'customer_redact',
  'customers/redact': 'customer_redact',
  'customers/data_request': 'data_request',
};

export async function registerWebhooks(client: NuvemshopClient) {
  const url = `${config.appUrl}/webhooks/nuvemshop`;
  const existing = await client.get<Array<{ id: number; event: string; url: string }>>('/webhooks').catch(() => []);
  for (const event of BUSINESS_EVENTS) {
    if (existing.some((w) => w.event === event && w.url === url)) continue;
    await client.post('/webhooks', { event, url });
  }
}
