/**
 * Ponta a ponta com Postgres real e servidores falsos da Nuvemshop e da Meta.
 * Roda só com TEST_DATABASE_URL definido (ex.: postgres://rc:rc@localhost:5432/recompra_test).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DB = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;
const STORE = 777;
const SECRET = 'client-secret-test';
const META_SECRET = 'meta-app-secret';

const calls = { ns: [] as Array<{ method: string; path: string; headers: http.IncomingHttpHeaders; body: any }>, wa: [] as Array<{ path: string; body: any }>, drafts: [] as any[] };

function iso(daysFromNow: number) { return new Date(Date.now() + daysFromNow * DAY).toISOString(); }
const item = (product_id: number, variant_id: number, price: string, name: string, quantity = 1) => ({ product_id, variant_id, price, name, quantity });
const RACAO = (q = 1) => item(100, 1000, '150.00', 'Ração Premium Adulto 10kg', q);
const PETISCO = item(300, 3000, '20.00', 'Petisco Bifinho Carne');
const COLEIRA = item(200, 2000, '80.00', 'Coleira de Couro');
let orderSeq = 1;
const order = (customerId: number, daysAgo: number, products: any[], extra: Record<string, unknown> = {}) => ({
  id: orderSeq++, number: 100 + orderSeq, customer: { id: customerId }, products, created_at: iso(-daysAgo), paid_at: iso(-daysAgo),
  payment_status: 'paid', status: 'closed', total: products.reduce((s, p) => s + Number(p.price) * p.quantity, 0).toFixed(2), ...extra,
});

const ORDERS = [
  order(1, 90, [RACAO()]), order(1, 60, [RACAO(), COLEIRA]), order(1, 30, [RACAO()]), order(1, 28, [RACAO()]),
  order(2, 90, [RACAO()]), order(2, 60, [RACAO()]), order(2, 30, [RACAO()]),
  order(3, 27, [RACAO()]),
  order(4, 35, [PETISCO]), order(4, 20, [PETISCO]), order(4, 5, [PETISCO]),
  order(3, 10, [RACAO()], { status: 'cancelled', payment_status: 'voided' }),
];
const CUSTOMERS = [
  { id: 1, name: 'Ana Paula Lima', email: 'ana@ex.com', phone: '(11) 98765-4321', accepts_marketing: true },
  { id: 2, name: 'Bruno Souza', email: 'bruno@ex.com', phone: '11912345678', accepts_marketing: false },
  { id: 3, name: 'Carla Dias', email: 'carla@ex.com', phone: null, billing_phone: '+55 21 99876-5432', accepts_marketing: true },
  { id: 4, name: 'Davi', email: 'davi@ex.com', phone: '11955554444', accepts_marketing: true },
];
const PRODUCTS = [
  { id: 100, name: { pt: 'Ração Premium Adulto 10kg' }, categories: [{ id: 1, name: { pt: 'Cães' } }] },
  { id: 200, name: { pt: 'Coleira de Couro' }, categories: [{ id: 2, name: { pt: 'Acessórios' } }] },
  { id: 300, name: { pt: 'Petisco Bifinho Carne' }, categories: [{ id: 1, name: { pt: 'Cães' } }] },
];

function listen(app: express.Express): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
}

function fakeNuvemshop() {
  const app = express();
  app.use(express.json());
  app.post('/apps/authorize/token', (req, res) => {
    if (req.body.client_secret !== SECRET || req.body.grant_type !== 'authorization_code') return res.status(401).json({ error: 'invalid' });
    res.json({ access_token: 'tok-777', token_type: 'bearer', scope: 'read_orders,read_customers,read_products,write_draft_orders', user_id: STORE });
  });
  const api = express.Router();
  api.use((req, res, next) => {
    calls.ns.push({ method: req.method, path: req.path, headers: req.headers, body: req.body });
    if (req.headers.authentication !== 'bearer tok-777' || !req.headers['user-agent']) return res.status(401).json({ error: 'auth' });
    res.set({ 'x-rate-limit-limit': '40', 'x-rate-limit-remaining': '39', 'x-rate-limit-reset': '500' });
    next();
  });
  const self = () => `http://${apiHost}/2025-03/${STORE}`;
  let apiHost = '';
  api.use((req, _res, next) => { apiHost = req.headers.host!; next(); });
  api.get('/webhooks', (_req, res) => res.json([]));
  api.post('/webhooks', (req, res) => res.status(201).json({ id: 1, ...req.body }));
  api.get('/products', (req, res) => {
    // Paginação real: 2 por página com header Link
    const page = Number(req.query.page ?? 1);
    const slice = PRODUCTS.slice((page - 1) * 2, page * 2);
    if (page * 2 < PRODUCTS.length) res.set('Link', `<${self()}/products?page=${page + 1}&per_page=200&fields=id,name,categories>; rel="next"`);
    res.json(slice);
  });
  api.get('/customers', (_req, res) => res.json(CUSTOMERS));
  api.get('/customers/:id', (req, res) => res.json(CUSTOMERS.find((c) => c.id === Number(req.params.id))));
  api.get('/orders', (req, res) => {
    expect(req.query.created_at_min).toBeTruthy();
    res.json(ORDERS);
  });
  api.get('/orders/:id', (req, res) => {
    const o = [...ORDERS, ...extraOrders].find((x) => x.id === Number(req.params.id));
    o ? res.json(o) : res.status(404).json({});
  });
  api.get('/products/:id/variants', (req, res) => {
    const id = Number(req.params.id);
    res.json([{ id: id * 10, price: id === 100 ? '150.00' : '20.00', promotional_price: null, stock: 10, stock_management: true }]);
  });
  api.post('/draft_orders', (req, res) => {
    calls.drafts.push(req.body);
    const id = 5000 + calls.drafts.length;
    res.status(201).json({ id, checkout_url: `https://loja.exemplo/checkout/v3/next/draft-${id}`, ...req.body });
  });
  api.get('/draft_orders/:id', (req, res) => res.json({ id: Number(req.params.id), order_id: null }));
  app.use(`/2025-03/${STORE}`, api);
  return app;
}

const extraOrders: any[] = [];

function fakeMeta() {
  const app = express();
  app.use(express.json());
  app.get('/v23.0/123', (_req, res) => res.json({ display_phone_number: '+55 11 4000-0000', id: '123' }));
  app.get('/v23.0/456/message_templates', (req, res) => res.json({ data: [{ name: req.query.name, status: 'APPROVED', language: 'pt_BR' }] }));
  app.post('/v23.0/123/messages', (req, res) => {
    if (req.headers.authorization !== 'Bearer wa-token-long-enough-123') return res.status(401).json({});
    calls.wa.push({ path: req.path, body: req.body });
    res.json({ messages: [{ id: `wamid.${calls.wa.length}` }] });
  });
  return app;
}

const sign = (body: string) => crypto.createHmac('sha256', SECRET).update(body).digest('hex');
const metaSign = (body: string) => 'sha256=' + crypto.createHmac('sha256', META_SECRET).update(body).digest('hex');

describe.skipIf(!DB)('fluxo completo', () => {
  let servers: http.Server[] = [];
  let appUrl = '';
  let cookie = '';
  let q: (sql: string, p?: unknown[]) => Promise<any[]>;
  let mods: any = {};

  const call = async (path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const res = await fetch(appUrl + path, {
      method: opts.method ?? 'GET', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', cookie, ...(opts.headers ?? {}) },
      body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
    });
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, headers: res.headers };
  };
  const waitFor = async (fn: () => Promise<boolean>, ms = 8000) => {
    const t0 = Date.now();
    while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 50)); }
  };

  beforeAll(async () => {
    const ns = await listen(fakeNuvemshop());
    const wa = await listen(fakeMeta());
    servers.push(ns.server, wa.server);
    Object.assign(process.env, {
      DATABASE_URL: DB, NUVEMSHOP_API_BASE: ns.url, NUVEMSHOP_TOKEN_URL: `${ns.url}/apps/authorize/token`,
      NUVEMSHOP_APP_ID: '9999', NUVEMSHOP_CLIENT_SECRET: SECRET, WHATSAPP_GRAPH_BASE: wa.url,
      META_APP_SECRET: META_SECRET, META_WEBHOOK_VERIFY_TOKEN: 'verify-me', ALLOW_MANUAL_RUN: 'true',
      ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'), SESSION_SECRET: 'session-secret', APP_URL: 'http://localhost',
    });
    delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN; // classificação por heurística

    const pool = (await import('../src/db/pool.js')).pool;
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await (await import('../src/db/migrate.js')).migrate();
    q = async (sql, p = []) => (await pool.query(sql, p)).rows;
    mods.daily = await import('../src/jobs/daily.js');
    mods.pool = pool;
    const app = await listen((await import('../src/server.js')).createApp());
    servers.push(app.server);
    appUrl = app.url;
  });

  afterAll(async () => {
    for (const s of servers) s.close();
    await mods.pool?.end();
  });

  it('instala via OAuth, registra webhooks e importa 12 meses', async () => {
    const r = await call('/auth/callback?code=abc');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/');
    cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('rc_session='))!;
    expect(cookie).toBeTruthy();

    await waitFor(async () => (await q('SELECT import_status FROM stores WHERE id=$1', [STORE]))[0]?.import_status === 'done');
    const hooks = calls.ns.filter((c) => c.method === 'POST' && c.path === '/webhooks').map((c) => c.body.event);
    expect(hooks.sort()).toEqual(['app/uninstalled', 'customer/updated', 'order/cancelled', 'order/created', 'order/paid']);
    expect(calls.ns.every((c) => c.headers['user-agent']?.includes('Recompra Certa'))).toBe(true);

    expect((await q('SELECT count(*)::int n FROM products'))[0].n).toBe(3); // 2 páginas
    const cyc = await q('SELECT customer_id, product_id, interval_days, interval_source FROM cycles WHERE product_id=100 ORDER BY customer_id');
    expect(cyc.find((c) => c.customer_id === 1)).toMatchObject({ interval_days: 30, interval_source: 'customer' }); // 30,30,(2 descartado)
    expect(cyc.find((c) => c.customer_id === 3)).toMatchObject({ interval_days: 30, interval_source: 'product' }); // pedido cancelado ignorado
    const carla = (await q('SELECT phone FROM customers WHERE id=3'))[0];
    expect(carla.phone).toBe('5521998765432');
  });

  it('sugere produtos de recompra e permite ligar', async () => {
    const r = await call('/api/products');
    expect(r.status).toBe(200);
    expect(r.json.map((p: any) => p.id).sort()).toEqual([100, 300]);
    expect((await call('/api/products/enable-suggested', { method: 'POST' })).json.enabled).toBe(2);
  });

  it('não envia sem WhatsApp conectado e com modelo aprovado', async () => {
    const r = await call('/api/run-now', { method: 'POST' });
    expect(r.json.blocked).toBe('envio_desligado');
  });

  it('conecta WhatsApp e verifica aprovação do modelo', async () => {
    const r = await call('/api/whatsapp', { method: 'PUT', body: { phone_number_id: '123', business_account_id: '456', access_token: 'wa-token-long-enough-123' } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ display_phone: '+55 11 4000-0000', template_status: 'APPROVED' });
    const enc = (await q('SELECT wa_token_enc FROM stores WHERE id=$1', [STORE]))[0].wa_token_enc;
    expect(enc).not.toContain('wa-token'); // cifrado em repouso
    const chk = await call('/api/whatsapp/check-template', { method: 'POST' });
    expect(chk.json.template_status).toBe('APPROVED');
    await call('/api/settings', { method: 'POST', body: { sending_enabled: true } });
    expect((await call('/api/me')).json.sending_blocker).toBeNull();
  });

  it('mostra a fila com bloqueios', async () => {
    const r = await call('/api/queue');
    const ana = r.json.find((x: any) => x.customer_id === 1);
    const bruno = r.json.find((x: any) => x.customer_id === 2);
    expect(ana.blocked_reason).toBeNull();
    expect(bruno.blocked_reason).toBe('no_consent');
  });

  it('cria Draft Order e envia o link no WhatsApp, só para quem pode receber', async () => {
    const r = await call('/api/run-now', { method: 'POST' });
    expect(r.json).toMatchObject({ sent: 2, failed: 0 });
    expect(r.json.skipped.no_consent).toBe(1);

    const anaDraft = calls.drafts.find((d) => d.contact_email === 'ana@ex.com');
    expect(anaDraft).toEqual({
      contact_name: 'Ana', contact_lastname: 'Paula Lima', contact_email: 'ana@ex.com', contact_phone: '+5511987654321',
      payment_status: 'unpaid', products: [{ variant_id: 1000, quantity: 1 }],
    });
    const anaMsg = calls.wa.find((m) => m.body.to === '5511987654321')!;
    expect(anaMsg.body.template.name).toBe('recompra_lembrete');
    expect(anaMsg.body.template.language.code).toBe('pt_BR');
    expect(anaMsg.body.template.components[0].parameters.map((p: any) => p.text)).toEqual([
      'Ana', 'Ração Premium Adulto 10kg', expect.stringMatching(/^https:\/\/loja\.exemplo\/checkout/),
    ]);
    expect(calls.wa.some((m) => m.body.to === '5511912345678')).toBe(false); // Bruno sem aceite

    const again = await call('/api/run-now', { method: 'POST' });
    expect(again.json.sent).toBe(0); // ciclo já lembrado / 1 por semana
  });

  it('rejeita webhook com assinatura inválida', async () => {
    const body = JSON.stringify({ store_id: STORE, event: 'order/paid', id: 1 });
    expect((await call('/webhooks/nuvemshop', { method: 'POST', body, headers: { 'x-linkedstore-hmac-sha256': 'errado' } })).status).toBe(401);
  });

  it('order/paid marca conversão e atualiza o próximo ciclo', async () => {
    const paid = order(1, 0, [RACAO(2)]);
    extraOrders.push(paid);
    const body = JSON.stringify({ store_id: STORE, event: 'order/paid', id: paid.id });
    const r = await call('/webhooks/nuvemshop', { method: 'POST', body, headers: { 'x-linkedstore-hmac-sha256': sign(body) } });
    expect(r.status).toBe(200);
    await waitFor(async () => (await q(`SELECT status FROM reminders WHERE customer_id=1`))[0]?.status === 'converted');
    const rem = (await q('SELECT revenue, converted_order_id FROM reminders WHERE customer_id=1'))[0];
    expect(rem).toMatchObject({ revenue: 300, converted_order_id: paid.id });
    const cyc = (await q('SELECT next_due_at FROM cycles WHERE customer_id=1 AND product_id=100'))[0];
    expect(new Date(cyc.next_due_at).getTime()).toBeGreaterThan(Date.now() + 20 * DAY);

    const res = await call('/api/results');
    expect(res.json).toMatchObject({ sent: 2, paid: 1, revenue: 300 });
  });

  it('order/cancelled desfaz a conversão', async () => {
    const paid = extraOrders[0];
    paid.status = 'cancelled';
    const body = JSON.stringify({ store_id: STORE, event: 'order/cancelled', id: paid.id });
    await call('/webhooks/nuvemshop', { method: 'POST', body, headers: { 'x-linkedstore-hmac-sha256': sign(body) } });
    await waitFor(async () => (await q(`SELECT status FROM reminders WHERE customer_id=1`))[0]?.status === 'sent');
  });

  it('cliente que responde SAIR deixa de receber', async () => {
    expect((await call('/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42')).status).toBe(200);
    const payload = JSON.stringify({ entry: [{ changes: [{ value: {
      metadata: { phone_number_id: '123' },
      messages: [{ from: '5521998765432', type: 'text', text: { body: 'Sair' } }],
      statuses: [{ id: 'wamid.1', status: 'delivered' }],
    } }] }] });
    expect((await call('/webhooks/whatsapp', { method: 'POST', body: payload, headers: { 'x-hub-signature-256': 'sha256=00' } })).status).toBe(401);
    expect((await call('/webhooks/whatsapp', { method: 'POST', body: payload, headers: { 'x-hub-signature-256': metaSign(payload) } })).status).toBe(200);
    await waitFor(async () => (await q('SELECT opted_out_at FROM customers WHERE id=3'))[0].opted_out_at !== null);
    expect(calls.wa.at(-1)!.body.type).toBe('text'); // confirmação
    expect((await q(`SELECT wa_status FROM reminders WHERE wa_message_id='wamid.1'`))[0].wa_status).toBe('delivered');
    // Novo ciclo da Carla (nova compra) não pode gerar lembrete: ela saiu.
    const { loadCandidates } = await import('../src/services/reminders.js');
    const { ineligibility } = await import('../src/domain/scheduling.js');
    await q(`UPDATE reminder_cycles SET cycle_purchase_at = cycle_purchase_at - interval '1 day' WHERE customer_id=3`);
    const carla = (await loadCandidates(STORE, new Date(Date.now() + 30 * DAY))).find((c: any) => c.customerId === 3)!;
    expect(ineligibility(carla, new Date(), { leadDays: 3, minDaysBetweenReminders: 7, maxOverdueDays: 14 })).toBe('opted_out');
  });

  it('pausar cliente tira da fila', async () => {
    await call('/api/customers/4/pause', { method: 'POST', body: { paused: true } });
    expect((await q('SELECT paused FROM customers WHERE id=4'))[0].paused).toBe(true);
    const queue = await call('/api/queue?days=30');
    const davi = queue.json.filter((x: any) => x.customer_id === 4);
    expect(davi.length).toBeGreaterThan(0);
    expect(davi.every((x: any) => x.paused && x.blocked_reason === 'paused')).toBe(true);
  });

  it('webhooks LGPD: exportação, exclusão de cliente e da loja', async () => {
    const dr = JSON.stringify({ store_id: STORE, customer: { id: 1, email: 'ana@ex.com' }, orders_requested: [], data_request: { id: 1 } });
    expect((await call('/webhooks/privacy/customers-data-request', { method: 'POST', body: dr, headers: { 'x-linkedstore-hmac-sha256': sign(dr) } })).status).toBe(200);
    const exp = (await q(`SELECT export FROM privacy_requests WHERE event='data_request'`))[0].export;
    expect(exp.data[0].customer.email).toBe('ana@ex.com');

    const cr = JSON.stringify({ store_id: STORE, customer: { id: 3 }, orders_to_redact: [] });
    expect((await call('/webhooks/privacy/customers-redact', { method: 'POST', body: cr, headers: { 'x-linkedstore-hmac-sha256': sign(cr) } })).status).toBe(200);
    expect((await q('SELECT count(*)::int n FROM customers WHERE id=3'))[0].n).toBe(0);
    expect((await q('SELECT count(*)::int n FROM orders WHERE customer_id=3'))[0].n).toBe(0);

    const un = JSON.stringify({ store_id: STORE, event: 'app/uninstalled', id: STORE });
    await call('/webhooks/nuvemshop', { method: 'POST', body: un, headers: { 'x-linkedstore-hmac-sha256': sign(un) } });
    await waitFor(async () => (await q('SELECT uninstalled_at FROM stores WHERE id=$1', [STORE]))[0].uninstalled_at !== null);
    expect((await q('SELECT access_token_enc FROM stores WHERE id=$1', [STORE]))[0].access_token_enc).toBeNull();

    const sr = JSON.stringify({ store_id: STORE });
    expect((await call('/webhooks/privacy/store-redact', { method: 'POST', body: sr, headers: { 'x-linkedstore-hmac-sha256': sign(sr) } })).status).toBe(200);
    expect((await q('SELECT count(*)::int n FROM stores'))[0].n).toBe(0);
    expect((await q('SELECT count(*)::int n FROM orders'))[0].n).toBe(0);
    expect((await q('SELECT count(*)::int n FROM reminders'))[0].n).toBe(0);
  });
});
