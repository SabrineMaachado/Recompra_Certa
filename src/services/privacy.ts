import { query, withTransaction } from '../db/pool.js';
import { normalizePhone } from '../domain/phone.js';

interface PrivacyCustomer { id?: number; email?: string; phone?: string; }

/** Resolve o cliente pelo id ou, na falta, por e-mail/telefone. */
async function customerIds(storeId: number, c: PrivacyCustomer | undefined): Promise<number[]> {
  if (!c) return [];
  if (c.id) return [Number(c.id)];
  const { rows } = await query<{ id: number }>(
    'SELECT id FROM customers WHERE store_id=$1 AND (lower(email)=lower($2) OR phone=$3)',
    [storeId, c.email ?? '', normalizePhone(c.phone) ?? ''],
  );
  return rows.map((r) => r.id);
}

/** app/store_redact: apaga tudo da loja (o cascade remove clientes, pedidos, ciclos, lembretes). */
export async function redactStore(storeId: number, payload: unknown) {
  await withTransaction(async (db) => {
    await db.query('DELETE FROM reminder_cycles WHERE store_id=$1', [storeId]);
    await db.query('DELETE FROM stores WHERE id=$1', [storeId]);
    await db.query('DELETE FROM webhook_log WHERE store_id=$1', [storeId]);
    await db.query(`INSERT INTO privacy_requests (store_id, event, payload) VALUES ($1,'store_redact',$2)`, [storeId, JSON.stringify(payload)]);
  });
}

/** customer/redact: apaga dados pessoais do cliente e seus pedidos guardados. */
export async function redactCustomer(storeId: number, payload: any) {
  const ids = await customerIds(storeId, payload?.customer);
  await withTransaction(async (db) => {
    for (const id of ids) {
      await db.query('DELETE FROM reminder_cycles WHERE store_id=$1 AND customer_id=$2', [storeId, id]);
      await db.query('DELETE FROM reminders WHERE store_id=$1 AND customer_id=$2', [storeId, id]);
      await db.query('DELETE FROM cycles WHERE store_id=$1 AND customer_id=$2', [storeId, id]);
      await db.query('DELETE FROM orders WHERE store_id=$1 AND customer_id=$2', [storeId, id]);
      await db.query('DELETE FROM customers WHERE store_id=$1 AND id=$2', [storeId, id]);
    }
    for (const orderId of payload?.orders_to_redact ?? []) {
      await db.query('DELETE FROM orders WHERE store_id=$1 AND id=$2', [storeId, Number(orderId)]);
    }
    // Guarda só o registro do pedido de exclusão, sem os dados pessoais.
    await db.query(`INSERT INTO privacy_requests (store_id, event, payload) VALUES ($1,'customer_redact',$2)`,
      [storeId, JSON.stringify({ customer_ids: ids, orders_to_redact: payload?.orders_to_redact ?? [] })]);
  });
}

/** customers/data_request: monta a exportação do que guardamos sobre o titular. */
export async function exportCustomerData(storeId: number, payload: any) {
  const ids = await customerIds(storeId, payload?.customer);
  const data: Record<string, unknown>[] = [];
  for (const id of ids) {
    const [customer, cycles, reminders, orders] = await Promise.all([
      query('SELECT id, name, email, phone, accepts_marketing, opted_out_at, paused FROM customers WHERE store_id=$1 AND id=$2', [storeId, id]),
      query('SELECT product_id, last_purchase_at, purchase_count, interval_days, next_due_at FROM cycles WHERE store_id=$1 AND customer_id=$2', [storeId, id]),
      query('SELECT items, status, sent_at, converted_at FROM reminders WHERE store_id=$1 AND customer_id=$2', [storeId, id]),
      query('SELECT id, number, created_at, payment_status, status, total FROM orders WHERE store_id=$1 AND customer_id=$2', [storeId, id]),
    ]);
    data.push({ customer: customer.rows[0] ?? null, cycles: cycles.rows, reminders: reminders.rows, orders: orders.rows });
  }
  const { rows } = await query(
    `INSERT INTO privacy_requests (store_id, event, payload, export) VALUES ($1,'data_request',$2,$3) RETURNING id`,
    [storeId, JSON.stringify(payload), JSON.stringify({ generated_at: new Date().toISOString(), data })],
  );
  return rows[0].id as number;
}
