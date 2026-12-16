import { query } from '../db/pool.js';
import { config } from '../config.js';
import type { NsCustomer, NsOrder, NsProduct } from '../nuvemshop/types.js';
import { getStore, nuvemshopFor } from './stores.js';
import { upsertCustomer, upsertOrderTx, upsertProduct } from './ingest.js';
import { recomputeCycles } from './cycles.js';
import { classifyProducts } from './classifier.js';

const running = new Set<number>();

async function progress(storeId: number, text: string) {
  await query('UPDATE stores SET import_progress=$2 WHERE id=$1', [storeId, text]);
}

/** Importa 12 meses de pedidos, todos os clientes e produtos; depois calcula ciclos e classifica produtos. */
export async function importStore(storeId: number) {
  if (running.has(storeId)) return;
  running.add(storeId);
  try {
    const store = await getStore(storeId);
    if (!store) throw new Error('Loja não encontrada');
    const ns = nuvemshopFor(store);
    await query(`UPDATE stores SET import_status='running', import_error=NULL WHERE id=$1`, [storeId]);

    let n = 0;
    for await (const page of ns.paginate<NsProduct>('/products', { fields: 'id,name,categories' })) {
      for (const p of page) await upsertProduct(storeId, p);
      n += page.length;
      await progress(storeId, `Produtos: ${n}`);
    }

    n = 0;
    for await (const page of ns.paginate<NsCustomer>('/customers')) {
      for (const c of page) await upsertCustomer(storeId, c);
      n += page.length;
      await progress(storeId, `Clientes: ${n}`);
    }

    const since = new Date();
    since.setMonth(since.getMonth() - config.nuvemshop.importMonths);
    n = 0;
    for await (const page of ns.paginate<NsOrder>('/orders', {
      created_at_min: since.toISOString(),
      status: 'any',
      fields: 'id,number,customer,products,created_at,paid_at,payment_status,status,total',
    })) {
      for (const o of page) await upsertOrderTx(storeId, o);
      n += page.length;
      await progress(storeId, `Pedidos: ${n}`);
    }

    await progress(storeId, 'Calculando intervalos');
    await recomputeCycles(storeId);
    await progress(storeId, 'Classificando produtos');
    await classifyProducts(storeId);
    await query(`UPDATE stores SET import_status='done', import_progress=NULL, imported_at=now() WHERE id=$1`, [storeId]);
  } catch (err: any) {
    console.error(`[import] loja ${storeId}:`, err);
    await query(`UPDATE stores SET import_status='error', import_error=$2 WHERE id=$1`, [storeId, String(err?.message ?? err)]);
  } finally {
    running.delete(storeId);
  }
}
