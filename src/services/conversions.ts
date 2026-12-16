import { config } from '../config.js';
import { query } from '../db/pool.js';
import type { NsDraftOrder, NsOrder } from '../nuvemshop/types.js';
import { upsertOrderTx } from './ingest.js';
import { recomputeCycles } from './cycles.js';
import { getStore, nuvemshopFor } from './stores.js';

const isPurchase = (o: NsOrder) => o.status !== 'cancelled' && ['paid', 'authorized', 'partially_paid'].includes(o.payment_status ?? '');

/**
 * Atribuição: pedido pago do cliente que contém produto lembrado, até ATTRIBUTION_DAYS após o envio.
 * Faturamento recuperado = soma dos itens lembrados no pedido (conservador).
 * Se o pedido nasceu do próprio Draft Order (forcedReminderId), conta o total do pedido.
 */
export async function attributeOrder(storeId: number, order: NsOrder, forcedReminderId?: number) {
  if (!order.customer?.id) return;
  if (!isPurchase(order)) {
    if (order.status === 'cancelled') {
      await query(
        `UPDATE reminders SET status='sent', converted_order_id=NULL, converted_at=NULL, revenue=NULL
          WHERE store_id=$1 AND converted_order_id=$2`, [storeId, order.id]);
    }
    return;
  }
  const already = await query('SELECT 1 FROM reminders WHERE store_id=$1 AND converted_order_id=$2', [storeId, order.id]);
  if (already.rowCount) return;

  const { rows } = await query<{ id: number; items: Array<{ product_id: number }> }>(
    `SELECT id, items FROM reminders
      WHERE store_id=$1 AND customer_id=$2 AND status='sent'
        AND sent_at <= $3::timestamptz AND sent_at >= $3::timestamptz - make_interval(days => $4)
        ${forcedReminderId ? 'AND id=$5' : ''}
      ORDER BY sent_at DESC`,
    forcedReminderId
      ? [storeId, order.customer.id, order.created_at, config.rules.attributionDays, forcedReminderId]
      : [storeId, order.customer.id, order.created_at, config.rules.attributionDays],
  );
  for (const r of rows) {
    const remindedProducts = new Set(r.items.map((i) => i.product_id));
    const matching = order.products.filter((p) => remindedProducts.has(p.product_id));
    if (!forcedReminderId && matching.length === 0) continue;
    const revenue = forcedReminderId
      ? Number(order.total ?? 0)
      : matching.reduce((s, p) => s + Number(p.price) * Number(p.quantity), 0);
    await query(
      `UPDATE reminders SET status='converted', converted_order_id=$2, converted_at=now(), revenue=$3 WHERE id=$1`,
      [r.id, order.id, Math.round(revenue * 100) / 100],
    );
    return; // um pedido converte no máximo um lembrete
  }
}

/** Busca o pedido completo, grava, recalcula o ciclo do cliente e verifica conversão. */
export async function syncOrder(storeId: number, orderId: number) {
  const store = await getStore(storeId);
  if (!store) return;
  const ns = nuvemshopFor(store);
  const order = await ns.get<NsOrder>(`/orders/${orderId}`);
  await upsertOrderTx(storeId, order);
  if (order.customer?.id) await recomputeCycles(storeId, order.customer.id);
  await attributeOrder(storeId, order);
}

/**
 * Confere os Draft Orders enviados (GET /draft_orders/{id}). Se a resposta indicar o pedido gerado
 * (order_id), atribui a conversão diretamente. Leitura defensiva: o campo pode não existir.
 */
export async function checkDrafts(storeId: number) {
  const store = await getStore(storeId);
  if (!store || store.uninstalled_at) return;
  const ns = nuvemshopFor(store);
  const { rows } = await query<{ id: number; draft_order_id: number }>(
    `SELECT id, draft_order_id FROM reminders
      WHERE store_id=$1 AND status='sent' AND draft_order_id IS NOT NULL
        AND sent_at >= now() - make_interval(days => $2)`,
    [storeId, config.rules.attributionDays],
  );
  for (const r of rows) {
    const draft = await ns.get<NsDraftOrder>(`/draft_orders/${r.draft_order_id}`).catch(() => null);
    const orderId = draft && (draft.order_id ?? (draft as any).order?.id);
    if (!orderId) continue;
    const order = await ns.get<NsOrder>(`/orders/${orderId}`);
    await upsertOrderTx(storeId, order);
    await attributeOrder(storeId, order, r.id);
  }
}
