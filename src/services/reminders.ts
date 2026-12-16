import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { ineligibility, planReminders, sendDate, type Candidate, type PlannedReminder } from '../domain/scheduling.js';
import { splitName, templateParams } from '../domain/message.js';
import type { NuvemshopClient } from '../nuvemshop/client.js';
import type { NsDraftOrder, NsVariant } from '../nuvemshop/types.js';
import { sendTemplate } from '../whatsapp/client.js';
import { getStore, hasWaCredentials, messagesThisMonth, nuvemshopFor, planOf, templateOf, waCredentials, type StoreRow } from './stores.js';

export interface RunSummary { storeId: number; planned: number; sent: number; failed: number; skipped: Record<string, number>; blocked?: string; }

/** Motivo pelo qual a loja não pode enviar (null = pode). */
export function sendingBlocker(store: StoreRow): string | null {
  if (store.uninstalled_at || !store.access_token_enc) return 'app_desinstalado';
  if (!store.sending_enabled) return 'envio_desligado';
  if (!hasWaCredentials(store)) return 'whatsapp_nao_conectado';
  if (store.wa_template_status !== 'APPROVED') return 'modelo_nao_aprovado';
  return null;
}

/** Candidatos: ciclos de produtos ligados com data prevista conhecida. */
export async function loadCandidates(storeId: number, until: Date): Promise<Candidate[]> {
  const { rows } = await query(
    `SELECT c.customer_id, c.product_id, p.name AS product_name, c.last_variant_id, c.last_quantity,
            c.next_due_at, c.last_purchase_at,
            cu.name, cu.email, cu.phone, COALESCE(cu.accepts_marketing,false) AS accepts_marketing,
            cu.opted_out_at IS NOT NULL AS opted_out, COALESCE(cu.paused,false) AS paused,
            EXISTS (SELECT 1 FROM reminder_cycles rc WHERE rc.store_id=c.store_id AND rc.customer_id=c.customer_id
                      AND rc.product_id=c.product_id AND rc.cycle_purchase_at=c.last_purchase_at) AS already
       FROM cycles c
       JOIN products p ON p.store_id=c.store_id AND p.id=c.product_id AND p.enabled
       LEFT JOIN customers cu ON cu.store_id=c.store_id AND cu.id=c.customer_id
      WHERE c.store_id=$1 AND c.next_due_at IS NOT NULL AND c.next_due_at <= $2`,
    [storeId, until],
  );
  return rows.map((r) => ({
    customerId: r.customer_id,
    productId: r.product_id,
    productName: r.product_name,
    variantId: r.last_variant_id,
    quantity: r.last_quantity ?? 1,
    nextDueAt: new Date(r.next_due_at),
    lastPurchaseAt: new Date(r.last_purchase_at),
    customer: { name: r.name, email: r.email, phone: r.phone, acceptsMarketing: r.accepts_marketing, optedOut: r.opted_out, paused: r.paused },
    alreadyReminded: r.already,
  }));
}

async function lastSentByCustomer(storeId: number): Promise<Map<number, Date>> {
  const { rows } = await query<{ customer_id: number; last: Date }>(
    `SELECT customer_id, max(sent_at) AS last FROM reminders WHERE store_id=$1 AND sent_at IS NOT NULL GROUP BY customer_id`,
    [storeId],
  );
  return new Map(rows.map((r) => [r.customer_id, new Date(r.last)]));
}

/** Escolhe a variante a recomprar: a mesma da última compra, se existir e tiver estoque. */
export function pickVariant(variants: NsVariant[], wanted: number | null): NsVariant | null {
  const inStock = (v: NsVariant) => v.stock === null || v.stock_management === false || (v.stock ?? 0) > 0;
  const same = variants.find((v) => v.id === wanted);
  if (same) return inStock(same) ? same : null;
  // Variante antiga sumiu: só segue se o produto tiver uma única variante disponível (sem adivinhar tamanho/cor).
  const available = variants.filter(inStock);
  return variants.length === 1 && available.length === 1 ? available[0] : null;
}

async function processReminder(store: StoreRow, ns: NuvemshopClient, plan: PlannedReminder, variantCache: Map<number, NsVariant[]>, now: Date) {
  const items: Array<{ product_id: number; variant_id: number; quantity: number; name: string; price: number | null }> = [];
  const cyclesCovered: Candidate[] = [];
  for (const c of plan.items) {
    let variants = variantCache.get(c.productId);
    if (!variants) {
      variants = await ns.get<NsVariant[]>(`/products/${c.productId}/variants`).catch(() => []);
      variantCache.set(c.productId, variants);
    }
    const v = pickVariant(variants, c.variantId);
    if (!v) continue;
    items.push({ product_id: c.productId, variant_id: v.id, quantity: c.quantity, name: c.productName, price: Number(v.promotional_price || v.price) || null });
    cyclesCovered.push(c);
  }
  const customer = plan.items[0].customer;

  // Reserva o(s) ciclo(s) antes de qualquer efeito externo: impede envio duplicado.
  const reminderId = await withTransaction(async (db) => {
    const status = items.length ? 'pending' : 'skipped';
    const { rows } = await db.query(
      `INSERT INTO reminders (store_id, customer_id, items, due_at, status, skip_reason) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [store.id, plan.customerId, JSON.stringify(items), plan.dueAt, status, items.length ? null : 'sem_estoque'],
    );
    const id = rows[0].id as number;
    for (const c of plan.items) {
      await db.query(
        `INSERT INTO reminder_cycles (reminder_id, store_id, customer_id, product_id, cycle_purchase_at) VALUES ($1,$2,$3,$4,$5)`,
        [id, store.id, c.customerId, c.productId, c.lastPurchaseAt],
      );
    }
    return id;
  }).catch((err) => { if (err.code === '23505') return null; throw err; });
  if (!reminderId || items.length === 0) return 'skipped' as const;

  let draft: NsDraftOrder | null = null;
  try {
    const { first, last } = splitName(customer.name);
    draft = await ns.post<NsDraftOrder>('/draft_orders', {
      contact_name: first,
      contact_lastname: last,
      contact_email: customer.email,
      contact_phone: customer.phone ? `+${customer.phone}` : undefined,
      payment_status: 'unpaid',
      products: items.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity })),
    });
    const checkoutUrl = draft.checkout_url;
    if (!checkoutUrl) throw new Error('Draft Order criado sem checkout_url');
    await query('UPDATE reminders SET draft_order_id=$2, checkout_url=$3 WHERE id=$1', [reminderId, draft.id, checkoutUrl]);

    const creds = waCredentials(store)!;
    const tpl = templateOf(store);
    const waId = await sendTemplate(creds, customer.phone!, tpl.name, tpl.lang, templateParams(customer.name, items.map((i) => i.name), checkoutUrl));
    await query(`UPDATE reminders SET status='sent', wa_message_id=$2, wa_status='accepted', sent_at=$3 WHERE id=$1`, [reminderId, waId, now]);
    return 'sent' as const;
  } catch (err: any) {
    await query(`UPDATE reminders SET status='failed', error=$2 WHERE id=$1`, [reminderId, String(err?.message ?? err).slice(0, 1000)]);
    if (draft?.id) await ns.delete(`/draft_orders/${draft.id}`).catch(() => undefined); // não deixa carrinho órfão
    return 'failed' as const;
  }
}

/** Rodada diária de uma loja. */
export async function runRemindersForStore(storeId: number, now = new Date()): Promise<RunSummary> {
  const summary: RunSummary = { storeId, planned: 0, sent: 0, failed: 0, skipped: {} };
  const store = await getStore(storeId);
  if (!store) { summary.blocked = 'loja_inexistente'; return summary; }
  const blocker = sendingBlocker(store);
  if (blocker) { summary.blocked = blocker; return summary; }

  const rules = config.rules;
  const until = new Date(now.getTime() + rules.leadDays * 86_400_000);
  const candidates = await loadCandidates(storeId, until);
  const quota = planOf(store).monthlyMessages - (await messagesThisMonth(storeId));
  const { planned, skipped } = planReminders(candidates, await lastSentByCustomer(storeId), now, rules, quota);
  for (const s of skipped) summary.skipped[s.reason] = (summary.skipped[s.reason] ?? 0) + 1;
  summary.planned = planned.length;

  const ns = nuvemshopFor(store);
  const variantCache = new Map<number, NsVariant[]>();
  for (const p of planned) {
    const r = await processReminder(store, ns, p, variantCache, now);
    if (r === 'sent') summary.sent++;
    else if (r === 'failed') summary.failed++;
    else summary.skipped.sem_estoque = (summary.skipped.sem_estoque ?? 0) + 1;
  }
  return summary;
}

/** Fila da semana: quem recebe lembrete nos próximos N dias (para a tela Fila). */
export async function upcomingQueue(storeId: number, days = 7, now = new Date()) {
  const rules = config.rules;
  const until = new Date(now.getTime() + (days + rules.leadDays) * 86_400_000);
  const candidates = await loadCandidates(storeId, until);
  return candidates
    .filter((c) => !c.alreadyReminded && now.getTime() - c.nextDueAt.getTime() <= rules.maxOverdueDays * 86_400_000)
    .map((c) => {
      const send = sendDate(c, rules.leadDays);
      const reason = ineligibility(c, send > now ? send : now, rules);
      return {
        customer_id: c.customerId,
        customer_name: c.customer.name,
        product_id: c.productId,
        product_name: c.productName,
        next_due_at: c.nextDueAt,
        send_at: send > now ? send : now,
        paused: c.customer.paused,
        blocked_reason: reason && reason !== 'not_yet' ? reason : null,
      };
    })
    .sort((a, b) => a.send_at.getTime() - b.send_at.getTime());
}

