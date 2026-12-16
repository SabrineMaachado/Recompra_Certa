import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { addDays, decideInterval, median, purchaseIntervals, saneIntervals } from '../domain/intervals.js';
import { PURCHASE_SQL } from './ingest.js';

interface PurchaseRow { customer_id: number; product_id: number; variant_id: number | null; quantity: number; created_at: Date; }

/**
 * Recalcula medianas por produto e ciclos por cliente x produto.
 * Com customerId, recalcula só aquele cliente (webhooks), mantendo as medianas da loja.
 */
export async function recomputeCycles(storeId: number, customerId?: number) {
  const bounds = { min: config.rules.minIntervalDays, max: config.rules.maxIntervalDays };
  const { rows } = await query<PurchaseRow>(
    `SELECT o.customer_id, i.product_id, i.variant_id, i.quantity, o.created_at
       FROM orders o JOIN order_items i ON i.store_id = o.store_id AND i.order_id = o.id
      WHERE o.store_id = $1 AND o.customer_id IS NOT NULL AND i.product_id IS NOT NULL AND ${PURCHASE_SQL}
        ${customerId ? 'AND o.customer_id = $2' : ''}
      ORDER BY o.created_at`,
    customerId ? [storeId, customerId] : [storeId],
  );

  // Agrupa compras por produto -> cliente
  const byProduct = new Map<number, Map<number, PurchaseRow[]>>();
  for (const r of rows) {
    const m = byProduct.get(r.product_id) ?? new Map<number, PurchaseRow[]>();
    const list = m.get(r.customer_id) ?? [];
    list.push(r);
    m.set(r.customer_id, list);
    byProduct.set(r.product_id, m);
  }

  const { rows: products } = await query<{ id: number; interval_override_days: number | null; store_median_days: number | null }>(
    'SELECT id, interval_override_days, store_median_days FROM products WHERE store_id = $1', [storeId],
  );
  const productInfo = new Map(products.map((p) => [p.id, p]));

  await withTransaction(async (db) => {
    if (!customerId) {
      // Medianas da loja por produto (todas as compras de todos os clientes)
      for (const [productId, customers] of byProduct) {
        const all: number[] = [];
        let repeat = 0;
        for (const purchases of customers.values()) {
          const iv = saneIntervals(purchaseIntervals(purchases.map((p) => p.created_at)), bounds);
          if (iv.length) repeat++;
          all.push(...iv);
        }
        const med = median(all);
        await db.query(
          'UPDATE products SET store_median_days=$3, repeat_buyers=$4, buyers=$5 WHERE store_id=$1 AND id=$2',
          [storeId, productId, med, repeat, customers.size],
        );
        const info = productInfo.get(productId);
        if (info) info.store_median_days = med;
      }
      await db.query('DELETE FROM cycles WHERE store_id = $1', [storeId]);
    } else {
      await db.query('DELETE FROM cycles WHERE store_id = $1 AND customer_id = $2', [storeId, customerId]);
    }

    for (const [productId, customers] of byProduct) {
      const info = productInfo.get(productId);
      for (const [cust, purchases] of customers) {
        const last = purchases[purchases.length - 1];
        const iv = saneIntervals(purchaseIntervals(purchases.map((p) => p.created_at)), bounds);
        const decision = decideInterval(iv, info?.interval_override_days ?? null, info?.store_median_days ?? null);
        await db.query(
          `INSERT INTO cycles (store_id, customer_id, product_id, last_variant_id, last_quantity, last_purchase_at,
                               purchase_count, interval_days, interval_source, next_due_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [storeId, cust, productId, last.variant_id, last.quantity, last.created_at, purchases.length,
           decision.days, decision.source, decision.days ? addDays(new Date(last.created_at), decision.days) : null],
        );
      }
    }
  });
}
