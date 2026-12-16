import { Router, type Request, type Response } from 'express';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { verifyMetaSignature, verifyNuvemshopHmac } from '../lib/crypto.js';
import { PRIVACY_EVENT_ALIASES } from '../nuvemshop/webhooks.js';
import type { NsCustomer } from '../nuvemshop/types.js';
import { syncOrder } from '../services/conversions.js';
import { upsertCustomer } from '../services/ingest.js';
import { getStore, nuvemshopFor, waCredentials } from '../services/stores.js';
import { exportCustomerData, redactCustomer, redactStore } from '../services/privacy.js';
import { isOptOut } from '../domain/message.js';
import { brPhoneVariants, normalizePhone } from '../domain/phone.js';
import { sendText } from '../whatsapp/client.js';

export const webhooksRouter = Router();
const raw = (req: Request) => (req as any).rawBody as Buffer;

async function log(source: string, storeId: number | null, event: string | null, resourceId: unknown, error?: string) {
  await query('INSERT INTO webhook_log (store_id, source, event, resource_id, error) VALUES ($1,$2,$3,$4,$5)',
    [storeId, source, event, resourceId == null ? null : String(resourceId), error ?? null]).catch(() => undefined);
}

export async function handleNuvemshopEvent(event: string, payload: any) {
  const storeId = Number(payload.store_id);
  const privacy = PRIVACY_EVENT_ALIASES[event];
  if (privacy === 'store_redact') return redactStore(storeId, payload);
  if (privacy === 'customer_redact') return redactCustomer(storeId, payload);
  if (privacy === 'data_request') { await exportCustomerData(storeId, payload); return; }

  const store = await getStore(storeId);
  if (!store) return;
  switch (event) {
    case 'app/uninstalled':
      await query(`UPDATE stores SET uninstalled_at=now(), access_token_enc=NULL, sending_enabled=false WHERE id=$1`, [storeId]);
      return;
    case 'order/created':
    case 'order/paid':
    case 'order/cancelled':
      if (!store.uninstalled_at) await syncOrder(storeId, Number(payload.id));
      return;
    case 'customer/updated': {
      if (store.uninstalled_at) return;
      const c = await nuvemshopFor(store).get<NsCustomer>(`/customers/${payload.id}`);
      await upsertCustomer(storeId, c);
      return;
    }
  }
}

/** Webhooks de negócio (registrados via API). Responde 200 rápido e processa em seguida. */
webhooksRouter.post('/webhooks/nuvemshop', (req: Request, res: Response) => {
  if (!verifyNuvemshopHmac(raw(req), req.header('x-linkedstore-hmac-sha256'), config.nuvemshop.clientSecret)) {
    return res.status(401).send('assinatura inválida');
  }
  const payload = req.body ?? {};
  res.sendStatus(200);
  const event = String(payload.event ?? '');
  handleNuvemshopEvent(event, payload)
    .then(() => log('nuvemshop', Number(payload.store_id) || null, event, payload.id))
    .catch((err) => { console.error(`[webhook] ${event}:`, err); return log('nuvemshop', Number(payload.store_id) || null, event, payload.id, String(err.message ?? err)); });
});

/**
 * Webhooks LGPD obrigatórios: uma URL por evento, configuradas no Portal de Parceiros.
 * Processa antes de responder para que uma falha gere retentativa.
 */
const privacyRoutes: Record<string, string> = {
  '/webhooks/privacy/store-redact': 'app/store_redact',
  '/webhooks/privacy/customers-redact': 'customer/redact',
  '/webhooks/privacy/customers-data-request': 'customers/data_request',
};
for (const [path, event] of Object.entries(privacyRoutes)) {
  webhooksRouter.post(path, async (req: Request, res: Response) => {
    if (!verifyNuvemshopHmac(raw(req), req.header('x-linkedstore-hmac-sha256'), config.nuvemshop.clientSecret)) {
      return res.status(401).send('assinatura inválida');
    }
    try {
      await handleNuvemshopEvent(event, req.body ?? {});
      await log('nuvemshop', Number(req.body?.store_id) || null, event, req.body?.customer?.id);
      res.sendStatus(200);
    } catch (err: any) {
      console.error(`[privacy] ${event}:`, err);
      res.sendStatus(500);
    }
  });
}

/** Verificação do webhook na Meta (GET com hub.challenge). */
webhooksRouter.get('/webhooks/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.whatsapp.verifyToken) {
    return res.status(200).send(String(req.query['hub.challenge']));
  }
  res.sendStatus(403);
});

export async function handleWhatsAppPayload(body: any) {
  for (const entry of body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      const phoneNumberId = value.metadata?.phone_number_id;
      const { rows } = await query<{ id: number }>('SELECT id FROM stores WHERE wa_phone_number_id=$1', [phoneNumberId]);
      const storeId = rows[0]?.id;
      if (!storeId) continue;

      for (const st of value.statuses ?? []) {
        await query('UPDATE reminders SET wa_status=$2 WHERE wa_message_id=$1', [st.id, st.status]);
        if (st.status === 'failed') {
          await query(`UPDATE reminders SET status='failed', error=$2 WHERE wa_message_id=$1 AND status='sent'`,
            [st.id, JSON.stringify(st.errors ?? []).slice(0, 1000)]);
        }
      }
      for (const msg of value.messages ?? []) {
        const text = msg.text?.body ?? msg.button?.text ?? msg.interactive?.button_reply?.title;
        if (!isOptOut(text)) continue;
        const phone = normalizePhone('+' + msg.from);
        await query('UPDATE customers SET opted_out_at=now() WHERE store_id=$1 AND phone = ANY($2) AND opted_out_at IS NULL', [storeId, brPhoneVariants(phone)]);
        await log('whatsapp', storeId, 'opt_out', null);
        const store = await getStore(storeId);
        const creds = store && waCredentials(store);
        if (creds) await sendText(creds, msg.from, 'Pronto! Você não vai mais receber lembretes de recompra desta loja.').catch(() => undefined);
      }
    }
  }
}

webhooksRouter.post('/webhooks/whatsapp', (req, res) => {
  if (!verifyMetaSignature(raw(req), req.header('x-hub-signature-256'), config.whatsapp.appSecret)) {
    return res.sendStatus(401);
  }
  res.sendStatus(200);
  handleWhatsAppPayload(req.body).catch((err) => console.error('[whatsapp webhook]', err));
});
