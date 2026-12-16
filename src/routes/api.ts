import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod/v4';
import { config, TEMPLATE_BODY } from '../config.js';
import { query } from '../db/pool.js';
import { encrypt, readSession } from '../lib/crypto.js';
import { renderPreview, templateParams } from '../domain/message.js';
import { getPhoneNumber, getTemplateStatus } from '../whatsapp/client.js';
import { importStore } from '../services/importer.js';
import { recomputeCycles } from '../services/cycles.js';
import { classifyProducts } from '../services/classifier.js';
import { runRemindersForStore, sendingBlocker, upcomingQueue } from '../services/reminders.js';
import { getStore, hasWaCredentials, messagesThisMonth, planOf, templateOf, waCredentials } from '../services/stores.js';
import { readCookie } from './auth.js';

export const apiRouter = Router();

type Authed = Request & { storeId: number };
function requireSession(req: Request, res: Response, next: NextFunction) {
  const storeId = readSession(readCookie(req, 'rc_session'));
  if (!storeId) return res.status(401).json({ error: 'sessao_expirada', login: '/auth/install' });
  (req as Authed).storeId = storeId;
  next();
}
apiRouter.use('/api', requireSession);

const wrap = (fn: (req: Authed, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => fn(req as Authed, res).catch(next);

apiRouter.get('/api/me', wrap(async (req, res) => {
  const store = await getStore(req.storeId);
  if (!store) return res.status(404).json({ error: 'loja_nao_encontrada' });
  const used = await messagesThisMonth(store.id);
  const plan = planOf(store);
  res.json({
    store_id: store.id,
    import: { status: store.import_status, progress: store.import_progress, error: store.import_error, at: store.imported_at },
    whatsapp: {
      connected: hasWaCredentials(store),
      display_phone: store.wa_display_phone,
      phone_number_id: store.wa_phone_number_id,
      business_account_id: store.wa_business_account_id,
      template: templateOf(store),
      template_status: store.wa_template_status,
      template_checked_at: store.wa_template_checked_at,
    },
    sending_enabled: store.sending_enabled,
    sending_blocker: sendingBlocker(store),
    usage: { used, limit: plan.monthlyMessages, plan: store.plan, plan_label: plan.label },
    allow_manual_run: config.allowManualRun,
  });
}));

// ---- Tela 1: Conectar WhatsApp ----
const WaSchema = z.object({
  phone_number_id: z.string().regex(/^\d+$/),
  business_account_id: z.string().regex(/^\d+$/),
  access_token: z.string().min(20).optional(),
  template_name: z.string().regex(/^[a-z0-9_]+$/).optional(),
  template_lang: z.string().optional(),
});

async function refreshTemplate(storeId: number) {
  const store = (await getStore(storeId))!;
  const creds = waCredentials(store);
  if (!creds) return null;
  const tpl = templateOf(store);
  const status = await getTemplateStatus(creds, tpl.name, tpl.lang);
  await query('UPDATE stores SET wa_template_status=$2, wa_template_checked_at=now() WHERE id=$1', [storeId, status]);
  return status;
}

apiRouter.put('/api/whatsapp', wrap(async (req, res) => {
  const body = WaSchema.parse(req.body);
  const store = (await getStore(req.storeId))!;
  const tokenEnc = body.access_token ? encrypt(body.access_token) : store.wa_token_enc;
  if (!tokenEnc) return res.status(400).json({ error: 'token_obrigatorio' });
  await query(
    `UPDATE stores SET wa_phone_number_id=$2, wa_business_account_id=$3, wa_token_enc=$4,
       wa_template_name=COALESCE($5, wa_template_name), wa_template_lang=COALESCE($6, wa_template_lang), wa_template_status=NULL
     WHERE id=$1`,
    [req.storeId, body.phone_number_id, body.business_account_id, tokenEnc, body.template_name ?? null, body.template_lang ?? null],
  );
  try {
    const creds = waCredentials((await getStore(req.storeId))!)!;
    const display = await getPhoneNumber(creds);
    await query('UPDATE stores SET wa_display_phone=$2 WHERE id=$1', [req.storeId, display]);
    const status = await refreshTemplate(req.storeId);
    res.json({ ok: true, display_phone: display, template_status: status });
  } catch (err: any) {
    res.status(400).json({ error: 'credenciais_whatsapp_invalidas', detail: String(err.message).slice(0, 300) });
  }
}));

apiRouter.post('/api/whatsapp/check-template', wrap(async (req, res) => {
  res.json({ template_status: await refreshTemplate(req.storeId) });
}));

apiRouter.post('/api/settings', wrap(async (req, res) => {
  const { sending_enabled } = z.object({ sending_enabled: z.boolean() }).parse(req.body);
  await query('UPDATE stores SET sending_enabled=$2 WHERE id=$1', [req.storeId, sending_enabled]);
  res.json({ ok: true });
}));

// ---- Tela 2: Produtos de recompra ----
apiRouter.get('/api/products', wrap(async (req, res) => {
  const filter = req.query.filter === 'all' ? '' : 'AND (ai_suggested OR enabled)';
  const { rows } = await query(
    `SELECT id, name, categories, ai_suggested, ai_reason, ai_source, enabled, interval_override_days,
            round(store_median_days)::int AS store_median_days, buyers, repeat_buyers
       FROM products WHERE store_id=$1 ${filter}
      ORDER BY enabled DESC, ai_suggested DESC NULLS LAST, repeat_buyers DESC, name LIMIT 500`,
    [req.storeId],
  );
  res.json(rows);
}));

apiRouter.patch('/api/products/:id', wrap(async (req, res) => {
  const body = z.object({
    enabled: z.boolean().optional(),
    interval_override_days: z.number().int().min(3).max(365).nullable().optional(),
  }).parse(req.body);
  await query(
    `UPDATE products SET enabled=COALESCE($3, enabled),
       interval_override_days=CASE WHEN $4::boolean THEN $5 ELSE interval_override_days END
     WHERE store_id=$1 AND id=$2`,
    [req.storeId, Number(req.params.id), body.enabled ?? null, body.interval_override_days !== undefined, body.interval_override_days ?? null],
  );
  if (body.interval_override_days !== undefined) await recomputeCycles(req.storeId);
  res.json({ ok: true });
}));

apiRouter.post('/api/products/enable-suggested', wrap(async (req, res) => {
  const r = await query('UPDATE products SET enabled=true WHERE store_id=$1 AND ai_suggested AND NOT enabled', [req.storeId]);
  res.json({ enabled: r.rowCount });
}));

apiRouter.post('/api/products/classify', wrap(async (req, res) => {
  res.json(await classifyProducts(req.storeId, true));
}));

apiRouter.post('/api/import', wrap(async (req, res) => {
  void importStore(req.storeId);
  res.json({ started: true });
}));

// ---- Tela 3: Mensagem (modelo fixo no MVP) ----
apiRouter.get('/api/message', wrap(async (req, res) => {
  const store = (await getStore(req.storeId))!;
  const sample = templateParams('Maria Souza', ['Ração Premium 10kg'], 'https://sualoja.lojavirtualnuvem.com.br/checkout/v3/next/...');
  res.json({
    template: templateOf(store),
    status: store.wa_template_status,
    body: TEMPLATE_BODY,
    variables: [{ n: 1, label: 'nome' }, { n: 2, label: 'produto' }, { n: 3, label: 'link' }],
    preview: renderPreview(sample),
    category: 'MARKETING',
  });
}));

// ---- Tela 4: Fila ----
apiRouter.get('/api/queue', wrap(async (req, res) => {
  const days = Math.min(Number(req.query.days ?? 7) || 7, 30);
  res.json(await upcomingQueue(req.storeId, days));
}));

apiRouter.post('/api/customers/:id/pause', wrap(async (req, res) => {
  const { paused } = z.object({ paused: z.boolean() }).parse(req.body);
  await query('UPDATE customers SET paused=$3 WHERE store_id=$1 AND id=$2', [req.storeId, Number(req.params.id), paused]);
  res.json({ ok: true });
}));

// ---- Tela 5: Resultados ----
apiRouter.get('/api/results', wrap(async (req, res) => {
  const days = Math.min(Number(req.query.days ?? 30) || 30, 365);
  const { rows: [totals] } = await query(
    `SELECT count(*) FILTER (WHERE sent_at IS NOT NULL)::int AS sent,
            count(*) FILTER (WHERE status='converted')::int AS paid,
            count(*) FILTER (WHERE status='failed')::int AS failed,
            COALESCE(sum(revenue) FILTER (WHERE status='converted'),0)::float AS revenue
       FROM reminders WHERE store_id=$1 AND created_at >= now() - make_interval(days => $2)`,
    [req.storeId, days],
  );
  const { rows: recent } = await query(
    `SELECT r.id, r.customer_id, cu.name AS customer_name, r.items, r.status, r.wa_status, r.sent_at,
            r.converted_at, r.revenue, r.error, r.skip_reason
       FROM reminders r LEFT JOIN customers cu ON cu.store_id=r.store_id AND cu.id=r.customer_id
      WHERE r.store_id=$1 ORDER BY r.created_at DESC LIMIT 50`,
    [req.storeId],
  );
  res.json({ days, ...totals, conversion_rate: totals.sent ? totals.paid / totals.sent : 0, recent });
}));

// ---- Tela 6: Plano e uso ----
apiRouter.get('/api/usage', wrap(async (req, res) => {
  const store = (await getStore(req.storeId))!;
  const used = await messagesThisMonth(store.id);
  const plan = planOf(store);
  res.json({
    plan: store.plan,
    plan_label: plan.label,
    price_brl: plan.priceBRL,
    limit: plan.monthlyMessages,
    used,
    estimated_meta_cost_brl: Math.round(used * config.whatsapp.costPerMessageBRL * 100) / 100,
    cost_per_message_brl: config.whatsapp.costPerMessageBRL,
    plans: config.plans,
  });
}));

apiRouter.get('/api/privacy-requests', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT id, event, received_at, export FROM privacy_requests WHERE store_id=$1 ORDER BY received_at DESC LIMIT 50`, [req.storeId]);
  res.json(rows);
}));

// Disparo manual (teste/homologação). Respeita todas as regras de envio.
apiRouter.post('/api/run-now', wrap(async (req, res) => {
  if (!config.allowManualRun) return res.status(403).json({ error: 'desabilitado' });
  res.json(await runRemindersForStore(req.storeId));
}));

apiRouter.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err?.name === 'ZodError') return res.status(400).json({ error: 'dados_invalidos', issues: err.issues });
  console.error('[api]', err);
  res.status(500).json({ error: 'erro_interno' });
});
