import { query } from '../db/pool.js';
import { decrypt } from '../lib/crypto.js';
import { NuvemshopClient } from '../nuvemshop/client.js';
import type { WaCredentials } from '../whatsapp/client.js';
import { config } from '../config.js';

export interface StoreRow {
  id: number;
  access_token_enc: string | null;
  scope: string | null;
  uninstalled_at: Date | null;
  import_status: string;
  import_progress: string | null;
  import_error: string | null;
  imported_at: Date | null;
  wa_phone_number_id: string | null;
  wa_business_account_id: string | null;
  wa_token_enc: string | null;
  wa_display_phone: string | null;
  wa_template_name: string | null;
  wa_template_lang: string | null;
  wa_template_status: string | null;
  wa_template_checked_at: Date | null;
  sending_enabled: boolean;
  plan: string;
}

export async function getStore(storeId: number): Promise<StoreRow | null> {
  const { rows } = await query<StoreRow>('SELECT * FROM stores WHERE id = $1', [storeId]);
  return rows[0] ?? null;
}

export function nuvemshopFor(store: StoreRow): NuvemshopClient {
  if (!store.access_token_enc || store.uninstalled_at) throw new Error(`Loja ${store.id} sem token ativo`);
  return new NuvemshopClient(store.id, decrypt(store.access_token_enc));
}

/** Conectado = credenciais salvas (sem decifrar o token). */
export function hasWaCredentials(store: StoreRow): boolean {
  return !!(store.wa_phone_number_id && store.wa_business_account_id && store.wa_token_enc);
}

export function waCredentials(store: StoreRow): WaCredentials | null {
  if (!store.wa_phone_number_id || !store.wa_business_account_id || !store.wa_token_enc) return null;
  return { phoneNumberId: store.wa_phone_number_id, businessAccountId: store.wa_business_account_id, accessToken: decrypt(store.wa_token_enc) };
}

export function templateOf(store: StoreRow) {
  return {
    name: store.wa_template_name ?? config.whatsapp.defaultTemplateName,
    lang: store.wa_template_lang ?? config.whatsapp.defaultTemplateLang,
  };
}

export function planOf(store: StoreRow) {
  return config.plans[store.plan] ?? config.plans.starter;
}

export async function messagesThisMonth(storeId: number): Promise<number> {
  const { rows } = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM reminders
      WHERE store_id = $1 AND sent_at >= date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'`,
    [storeId],
  );
  return rows[0].n;
}
