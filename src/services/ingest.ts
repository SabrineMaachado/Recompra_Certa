import type { PoolClient } from 'pg';
import { pool, withTransaction } from '../db/pool.js';
import { localized } from '../nuvemshop/client.js';
import type { NsCustomer, NsOrder, NsProduct } from '../nuvemshop/types.js';
import { normalizePhone } from '../domain/phone.js';

type Db = Pick<PoolClient, 'query'>;

/** Pedido conta como compra quando pago (ou autorizado) e não cancelado. */
export const PURCHASE_SQL = `o.status IS DISTINCT FROM 'cancelled' AND o.payment_status IN ('paid','authorized','partially_paid')`;

export async function upsertOrder(storeId: number, o: NsOrder, db: Db = pool) {
  await db.query(
    `INSERT INTO orders (store_id, id, number, customer_id, created_at, paid_at, payment_status, status, total)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (store_id, id) DO UPDATE SET number=EXCLUDED.number, customer_id=EXCLUDED.customer_id,
       paid_at=EXCLUDED.paid_at, payment_status=EXCLUDED.payment_status, status=EXCLUDED.status, total=EXCLUDED.total`,
    [storeId, o.id, o.number ?? null, o.customer?.id ?? null, o.created_at, o.paid_at ?? null, o.payment_status ?? null, o.status ?? null, o.total != null ? Number(o.total) : null],
  );
  await db.query('DELETE FROM order_items WHERE store_id=$1 AND order_id=$2', [storeId, o.id]);
  const items = o.products ?? [];
  for (let i = 0; i < items.length; i++) {
    const p = items[i];
    await db.query(
      `INSERT INTO order_items (store_id, order_id, line, product_id, variant_id, quantity, price, name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [storeId, o.id, i, p.product_id ?? null, p.variant_id ?? null, Number(p.quantity) || 1, p.price != null ? Number(p.price) : null, p.name ?? null],
    );
  }
}

export async function upsertOrderTx(storeId: number, o: NsOrder) {
  await withTransaction((c) => upsertOrder(storeId, o, c));
}

export function customerPhone(c: NsCustomer): string | null {
  return normalizePhone(c.phone) ?? normalizePhone(c.billing_phone) ?? normalizePhone(c.default_address?.phone);
}

export async function upsertCustomer(storeId: number, c: NsCustomer, db: Db = pool) {
  await db.query(
    `INSERT INTO customers (store_id, id, name, email, phone, accepts_marketing, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6, now())
     ON CONFLICT (store_id, id) DO UPDATE SET name=EXCLUDED.name, email=EXCLUDED.email, phone=EXCLUDED.phone,
       accepts_marketing=EXCLUDED.accepts_marketing, updated_at=now()`,
    [storeId, c.id, c.name ?? null, c.email ?? null, customerPhone(c), c.accepts_marketing === true],
  );
}

export async function upsertProduct(storeId: number, p: NsProduct, db: Db = pool) {
  await db.query(
    `INSERT INTO products (store_id, id, name, categories) VALUES ($1,$2,$3,$4)
     ON CONFLICT (store_id, id) DO UPDATE SET name=EXCLUDED.name, categories=EXCLUDED.categories`,
    [storeId, p.id, localized(p.name) || `Produto ${p.id}`, (p.categories ?? []).map((c) => localized(c.name)).filter(Boolean)],
  );
}
