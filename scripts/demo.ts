/**
 * Modo demonstração: sobe o app com uma Nuvemshop e uma Meta simuladas e uma loja fictícia.
 * Nada sai para a internet. Requer só um Postgres (docker compose up -d).
 *
 *   npm run demo
 *
 * Depois abra http://localhost:3000/auth/callback?code=demo
 */
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import pg from 'pg';

const APP_PORT = Number(process.env.PORT ?? 3000);
const NS_PORT = 4001;
const PHONE_PORT = 4002;
const STORE = 1001;
const CLIENT_SECRET = 'demo-client-secret';
const META_SECRET = 'demo-meta-secret';
const DATABASE_URL = process.env.DEMO_DATABASE_URL ?? 'postgres://rc:rc@localhost:5432/recompra_demo';
const APP = `http://localhost:${APP_PORT}`;
const NS = `http://localhost:${NS_PORT}`;
const PHONE = `http://localhost:${PHONE_PORT}`;
const DAY = 86_400_000;

// ---------------- Loja fictícia ----------------
const PRODUCTS = [
  { id: 100, name: 'Ração Premium Cães Adultos 10kg', cat: 'Cães', price: 189.9, every: 30 },
  { id: 300, name: 'Petisco Bifinho de Carne 500g', cat: 'Cães', price: 32.9, every: 15 },
  { id: 400, name: 'Areia Sanitária Grãos Finos 4kg', cat: 'Gatos', price: 44.9, every: 21 },
  { id: 500, name: 'Shampoo Pelos Claros 500ml', cat: 'Higiene', price: 39.9, every: 45 },
  { id: 200, name: 'Coleira de Couro Ajustável', cat: 'Acessórios', price: 79.9, every: 0 },
  { id: 600, name: 'Brinquedo Mordedor de Corda', cat: 'Brinquedos', price: 24.9, every: 0 },
];
const NAMES = [
  'Ana Paula Lima', 'Bruno Souza', 'Carla Dias', 'Daniel Rocha', 'Elisa Martins', 'Felipe Araújo', 'Gabriela Nunes',
  'Henrique Alves', 'Isabela Castro', 'João Pedro Silva', 'Karina Melo', 'Lucas Ferreira', 'Mariana Costa',
  'Nicolas Ribeiro', 'Olívia Teixeira', 'Paulo Henrique Gomes', 'Rafaela Pinto', 'Sérgio Moreira', 'Tatiane Barros',
  'Vinícius Cardoso', 'Yasmin Freitas', 'Wagner Lopes',
];

let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const iso = (daysFromNow: number) => new Date(Date.now() + daysFromNow * DAY).toISOString();

const CUSTOMERS = NAMES.map((name, i) => {
  const first = name.split(' ')[0].normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return {
    id: i + 1,
    name,
    email: `${first}${i + 1}@exemplo.com.br`,
    phone: `(11) 9${String(8000_0000 + i * 1371).slice(0, 4)}-${String(1000 + i * 37).slice(0, 4)}`,
    accepts_marketing: i % 6 !== 1, // alguns sem aceite (LGPD)
  };
});

type Order = { id: number; number: number; customer: { id: number }; products: any[]; created_at: string; paid_at: string | null; payment_status: string; status: string; total: string };
const ORDERS: Order[] = [];
let orderSeq = 5000;
function addOrder(customerId: number, daysAgo: number, items: Array<{ p: (typeof PRODUCTS)[number]; q: number }>, paid = true): Order {
  const products = items.map(({ p, q }) => ({ product_id: p.id, variant_id: p.id * 10, quantity: q, price: p.price.toFixed(2), name: p.name }));
  const o: Order = {
    id: ++orderSeq, number: orderSeq - 4000, customer: { id: customerId }, products,
    created_at: iso(-daysAgo), paid_at: paid ? iso(-daysAgo) : null,
    payment_status: paid ? 'paid' : 'pending', status: 'closed',
    total: products.reduce((s, x) => s + Number(x.price) * x.quantity, 0).toFixed(2),
  };
  ORDERS.push(o);
  return o;
}

// Histórico de 12 meses: cada cliente compra 1-2 itens de consumo no seu próprio ritmo.
for (const c of CUSTOMERS) {
  const consumables = PRODUCTS.filter((p) => p.every > 0);
  const mine = [consumables[c.id % consumables.length], ...(c.id % 3 === 0 ? [consumables[(c.id + 1) % consumables.length]] : [])];
  for (const p of mine) {
    const own = Math.round(p.every * (0.85 + rand() * 0.3)); // ritmo do cliente
    // Última compra posicionada para que parte vença agora e parte nos próximos dias.
    const dueIn = ((c.id * 7 + p.id) % 24) - 2; // vencimentos espalhados entre -2 e +21 dias
    const daysSinceLast = Math.max(1, own - dueIn);
    const count = 2 + (c.id % 4);
    for (let k = count - 1; k >= 0; k--) addOrder(c.id, daysSinceLast + k * own, [{ p, q: p.id === 300 ? 2 : 1 }]);
  }
  if (c.id % 4 === 0) addOrder(c.id, 120 + c.id, [{ p: PRODUCTS[4], q: 1 }]);
  if (c.id % 5 === 0) addOrder(c.id, 80 + c.id, [{ p: PRODUCTS[5], q: 2 }]);
}
ORDERS.sort((a, b) => a.created_at.localeCompare(b.created_at));

const sign = (body: string, secret: string) => crypto.createHmac('sha256', secret).update(body).digest('hex');
const nsWebhook = (payload: Record<string, unknown>) => {
  const body = JSON.stringify(payload);
  return fetch(`${APP}/webhooks/nuvemshop`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-linkedstore-hmac-sha256': sign(body, CLIENT_SECRET) }, body });
};
const metaWebhook = (value: Record<string, unknown>) => {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value }] }] });
  return fetch(`${APP}/webhooks/whatsapp`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=' + sign(body, META_SECRET) }, body });
};

const page = (title: string, body: string) => `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:15px/1.45 system-ui,sans-serif;margin:0;background:#f2f4f7;color:#1d2433}.wrap{max-width:460px;margin:24px auto;padding:0 16px}
.card{background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:18px;margin-bottom:14px}.btn{display:inline-block;background:#12805c;color:#fff;border:0;border-radius:8px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
.btn.gray{background:#fff;color:#1d2433;border:1px solid #d0d5dd}.muted{color:#667085;font-size:13px}.bubble{background:#dcf8c6;border-radius:10px;padding:10px 12px;margin:8px 0;white-space:pre-wrap;word-break:break-word}
.bubble.me{background:#fff;border:1px solid #e4e7ec;margin-left:40px}h1{font-size:20px}h2{font-size:16px;margin:0 0 6px}table{width:100%;border-collapse:collapse}td{padding:6px 0;border-bottom:1px solid #eee}</style></head>
<body><div class="wrap">${body}</div></body></html>`;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

// ---------------- Nuvemshop simulada ----------------
const drafts = new Map<number, { body: any; orderId: number | null }>();
let draftSeq = 900;

function fakeNuvemshop() {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  app.post('/apps/authorize/token', (_req, res) =>
    res.json({ access_token: 'demo-token', token_type: 'bearer', scope: 'read_orders,read_customers,read_products,write_draft_orders', user_id: STORE }));

  const api = express.Router();
  api.get('/webhooks', (_req, res) => res.json([]));
  api.post('/webhooks', (req, res) => res.status(201).json({ id: Date.now(), ...req.body }));
  api.get('/products', (_req, res) => res.json(PRODUCTS.map((p) => ({ id: p.id, name: { pt: p.name }, categories: [{ id: 1, name: { pt: p.cat } }] }))));
  api.get('/customers', (_req, res) => res.json(CUSTOMERS));
  api.get('/customers/:id', (req, res) => res.json(CUSTOMERS.find((c) => c.id === Number(req.params.id))));
  api.get('/orders', (req, res) => {
    const page = Number(req.query.page ?? 1);
    const slice = ORDERS.slice((page - 1) * 200, page * 200);
    if (page * 200 < ORDERS.length) res.set('Link', `<${NS}/2025-03/${STORE}/orders?page=${page + 1}&per_page=200>; rel="next"`);
    res.json(slice);
  });
  api.get('/orders/:id', (req, res) => {
    const o = ORDERS.find((x) => x.id === Number(req.params.id));
    o ? res.json(o) : res.status(404).json({ description: 'Not found' });
  });
  api.get('/products/:id/variants', (req, res) => {
    const p = PRODUCTS.find((x) => x.id === Number(req.params.id));
    res.json(p ? [{ id: p.id * 10, price: p.price.toFixed(2), promotional_price: null, stock: 25, stock_management: true }] : []);
  });
  api.post('/draft_orders', (req, res) => {
    const id = ++draftSeq;
    drafts.set(id, { body: req.body, orderId: null });
    console.log(`  🛒 Draft Order #${id} criado para ${req.body.contact_name} ${req.body.contact_lastname}`);
    res.status(201).json({ id, checkout_url: `${NS}/checkout/${id}`, ...req.body });
  });
  api.get('/draft_orders/:id', (req, res) => {
    const d = drafts.get(Number(req.params.id));
    d ? res.json({ id: Number(req.params.id), order_id: d.orderId }) : res.status(404).json({});
  });
  api.delete('/draft_orders/:id', (req, res) => { drafts.delete(Number(req.params.id)); res.json({}); });
  app.use(`/2025-03/${STORE}`, api);

  // Checkout simulado (o link que vai no WhatsApp)
  app.get('/checkout/:id', (req, res) => {
    const d = drafts.get(Number(req.params.id));
    if (!d) return res.status(404).send(page('Checkout', '<div class="card">Carrinho não encontrado.</div>'));
    const lines = d.body.products.map((it: any) => {
      const p = PRODUCTS.find((x) => x.id * 10 === it.variant_id)!;
      return { name: p.name, q: it.quantity, total: p.price * it.quantity };
    });
    const total = lines.reduce((s: number, l: any) => s + l.total, 0);
    const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    res.send(page('Checkout', `<h1>Pet Shop Demo · Checkout</h1>
      <div class="card"><h2>Olá, ${esc(d.body.contact_name)}! Seu carrinho já está pronto</h2>
      <table>${lines.map((l: any) => `<tr><td>${l.q}× ${esc(l.name)}</td><td style="text-align:right">${brl(l.total)}</td></tr>`).join('')}
      <tr><td><b>Total</b></td><td style="text-align:right"><b>${brl(total)}</b></td></tr></table></div>
      ${d.orderId ? '<div class="card">✅ Pedido já pago.</div>' : `<form method="post" action="/checkout/${req.params.id}/pay"><button class="btn">Pagar com Pix</button></form>
      <p class="muted">Simulação: o pagamento é aprovado na hora e a Nuvemshop avisa o app pelo webhook order/paid.</p>`}`));
  });
  app.post('/checkout/:id/pay', async (req, res) => {
    const id = Number(req.params.id);
    const d = drafts.get(id);
    if (!d) return res.redirect(`/checkout/${id}`);
    if (!d.orderId) {
      const customer = CUSTOMERS.find((c) => c.email === d.body.contact_email)!;
      const items = d.body.products.map((it: any) => ({ p: PRODUCTS.find((x) => x.id * 10 === it.variant_id)!, q: it.quantity }));
      const o = addOrder(customer.id, 0, items);
      d.orderId = o.id;
      console.log(`  💸 ${customer.name} pagou com Pix (pedido #${o.number}, ${o.total}). Enviando webhook order/paid…`);
      await nsWebhook({ store_id: STORE, event: 'order/paid', id: o.id });
    }
    res.send(page('Pago', `<div class="card"><h2>✅ Pagamento aprovado</h2><p>Obrigado! Veja a conversão em <a href="${APP}/#results">Resultados</a> no painel.</p></div>`));
  });
  return app;
}

// ---------------- Meta (WhatsApp) simulada + "celular" ----------------
type Msg = { id: string; to: string; text: string; at: Date; status: string; fromCustomer?: boolean };
const inbox: Msg[] = [];

function fakeMeta(templateBody: string) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  const v = express.Router();
  v.get('/:phoneId', (req, res) => res.json({ id: req.params.phoneId, display_phone_number: '+55 11 4000-1234' }));
  v.get('/:waba/message_templates', (req, res) => res.json({ data: [{ name: req.query.name, status: 'APPROVED', language: 'pt_BR' }] }));
  v.post('/:phoneId/messages', (req, res) => {
    const id = `wamid.demo.${inbox.length + 1}`;
    const b = req.body;
    const text = b.type === 'template'
      ? templateBody.replace(/\{\{(\d+)\}\}/g, (_: string, i: string) => b.template.components[0].parameters[Number(i) - 1]?.text ?? '')
      : b.text?.body ?? '';
    inbox.push({ id, to: b.to, text, at: new Date(), status: 'sent' });
    console.log(`  📱 WhatsApp para +${b.to}: ${text.slice(0, 90)}…`);
    // Simula entrega e leitura
    if (b.type === 'template') {
      setTimeout(() => void metaWebhook({ metadata: { phone_number_id: req.params.phoneId }, statuses: [{ id, status: 'delivered' }] }), 1500);
      setTimeout(() => void metaWebhook({ metadata: { phone_number_id: req.params.phoneId }, statuses: [{ id, status: 'read' }] }), 4000);
    }
    res.json({ messaging_product: 'whatsapp', messages: [{ id }] });
  });
  app.use('/v23.0', v);

  app.get('/', (_req, res) => {
    const phones = [...new Set(inbox.map((m) => m.to))];
    const html = phones.length === 0
      ? '<div class="card">Nenhuma mensagem ainda. No painel, vá em <b>4. Fila</b> e clique em <b>Rodar envio agora</b>.</div>'
      : phones.map((to) => {
        const c = CUSTOMERS.find((x) => x.phone.replace(/\D/g, '').endsWith(to.slice(2)));
        const msgs = inbox.filter((m) => m.to === to);
        return `<div class="card"><h2>${esc(c?.name ?? '+' + to)} <span class="muted">+${to}</span></h2>
          ${msgs.map((m) => `<div class="bubble ${m.fromCustomer ? 'me' : ''}">${esc(m.text).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')}</div>`).join('')}
          <form method="post" action="/reply" style="margin-top:8px"><input type="hidden" name="to" value="${to}"><input type="hidden" name="phoneId" value="${esc(lastPhoneId)}">
          <button class="btn gray">Responder "SAIR"</button></form></div>`;
      }).join('');
    res.send(page('Celular simulado', `<h1>📱 Celular simulado</h1><p class="muted">Mensagens que o app enviou pelo WhatsApp. Toque no link para abrir o carrinho. Atualize a página para ver novas mensagens.</p>${html}`));
  });
  app.post('/reply', async (req, res) => {
    const to = String(req.body.to);
    inbox.push({ id: `in.${Date.now()}`, to, text: 'SAIR', at: new Date(), status: 'received', fromCustomer: true });
    console.log(`  🚫 +${to} respondeu SAIR`);
    await metaWebhook({ metadata: { phone_number_id: req.body.phoneId }, messages: [{ from: to, id: `in.${Date.now()}`, type: 'text', text: { body: 'SAIR' } }] });
    setTimeout(() => res.redirect('/'), 400);
  });
  return app;
}
let lastPhoneId = '';

// ---------------- Inicialização ----------------
async function ensureDatabase() {
  const url = new URL(DATABASE_URL);
  const dbName = url.pathname.slice(1);
  if (!/demo/.test(dbName)) throw new Error(`Por segurança, o banco do demo precisa ter "demo" no nome (recebi "${dbName}").`);
  const admin = new URL(DATABASE_URL);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  const exists = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [dbName]);
  if (!exists.rowCount) await client.query(`CREATE DATABASE "${dbName}"`);
  await client.end();
}

const listen = (app: express.Express, port: number) => new Promise<http.Server>((r) => { const s = app.listen(port, () => r(s)); });

async function main() {
  await ensureDatabase();
  Object.assign(process.env, {
    DATABASE_URL, PORT: String(APP_PORT), APP_URL: APP,
    NUVEMSHOP_APP_ID: 'demo', NUVEMSHOP_CLIENT_SECRET: CLIENT_SECRET,
    NUVEMSHOP_API_BASE: NS, NUVEMSHOP_TOKEN_URL: `${NS}/apps/authorize/token`, NUVEMSHOP_AUTHORIZE_HOST: APP,
    WHATSAPP_GRAPH_BASE: PHONE, META_APP_SECRET: META_SECRET, META_WEBHOOK_VERIFY_TOKEN: 'demo',
    ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'), SESSION_SECRET: crypto.randomBytes(16).toString('hex'),
    ALLOW_MANUAL_RUN: 'true', DAILY_CRON: '0 0 31 2 *', // cron que nunca dispara: no demo o envio é pelo botão
  });
  if (!process.env.DEMO_USE_CLAUDE) { delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN; }

  const { pool } = await import('../src/db/pool.js');
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  const { migrate } = await import('../src/db/migrate.js');
  await migrate();
  const { TEMPLATE_BODY } = await import('../src/config.js');
  const { createApp } = await import('../src/server.js');

  // Login de demonstração: /auth/install vai direto para o callback com um code.
  const app = createApp();
  app.get('/apps/:id/authorize', (req, res) => res.redirect(`/auth/callback?code=demo&state=${encodeURIComponent(String(req.query.state ?? ''))}`));
  await listen(fakeNuvemshop(), NS_PORT);
  const meta = fakeMeta(TEMPLATE_BODY);
  await listen(meta, PHONE_PORT);
  // Guarda o phone_number_id que a lojista cadastrar, para o botão SAIR
  setInterval(async () => {
    const { rows } = await pool.query('SELECT wa_phone_number_id FROM stores LIMIT 1').catch(() => ({ rows: [] as any[] }));
    lastPhoneId = rows[0]?.wa_phone_number_id ?? lastPhoneId;
  }, 1000).unref();
  await listen(app, APP_PORT);

  console.log(`
  ┌──────────────────────────────────────────────────────────────┐
  │  Recompra Certa · modo demonstração                          │
  └──────────────────────────────────────────────────────────────┘
  Loja fictícia "Pet Shop Demo": ${PRODUCTS.length} produtos, ${CUSTOMERS.length} clientes, ${ORDERS.length} pedidos em 12 meses.

  1) Instalar o app (OAuth simulado):   ${APP}/auth/callback?code=demo
  2) Em "2. Produtos": ligue os sugeridos.
  3) Em "1. WhatsApp", preencha:
        ID do número ........ 1234567890
        WABA ID ............. 9876543210
        Token ............... token-de-demonstracao-123
     e ligue o envio automático.
  4) Em "4. Fila": clique em "Rodar envio agora".
  5) Celular simulado:                  ${PHONE}
     Toque no link → "Pagar com Pix" → veja em "5. Resultados".
     Ou toque em "Responder SAIR" para descadastrar o cliente.

  Ctrl+C para sair.
`);
}

main().catch((err) => { console.error(err); process.exit(1); });
