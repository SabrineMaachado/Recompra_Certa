import { query } from '../db/pool.js';
import { checkDrafts } from '../services/conversions.js';
import { recomputeCycles } from '../services/cycles.js';
import { runRemindersForStore, type RunSummary } from '../services/reminders.js';
import { getStore, waCredentials, templateOf } from '../services/stores.js';
import { getTemplateStatus } from '../whatsapp/client.js';

/** Rodada diária: para cada loja ativa, confere conversões, recalcula ciclos e envia lembretes. */
export async function runDaily(now = new Date()): Promise<RunSummary[]> {
  const { rows } = await query<{ id: number }>(
    `SELECT id FROM stores WHERE uninstalled_at IS NULL AND access_token_enc IS NOT NULL AND import_status='done'`,
  );
  const results: RunSummary[] = [];
  for (const { id } of rows) {
    try {
      await checkDrafts(id).catch((err) => console.error(`[daily] drafts loja ${id}:`, err.message));
      await recomputeCycles(id);
      const store = await getStore(id);
      const creds = store && waCredentials(store);
      if (store && creds && store.sending_enabled) {
        const tpl = templateOf(store);
        const status = await getTemplateStatus(creds, tpl.name, tpl.lang).catch(() => store.wa_template_status);
        await query('UPDATE stores SET wa_template_status=$2, wa_template_checked_at=now() WHERE id=$1', [id, status]);
      }
      const summary = await runRemindersForStore(id, now);
      console.log('[daily]', JSON.stringify(summary));
      results.push(summary);
    } catch (err) {
      console.error(`[daily] loja ${id}:`, err);
    }
  }
  return results;
}
