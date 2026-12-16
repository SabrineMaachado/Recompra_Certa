'use strict';
const $ = (sel, el = document) => el.querySelector(sel);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const date = (d) => (d ? new Date(d).toLocaleDateString('pt-BR') : '—');
const dateTime = (d) => (d ? new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
let me = null;

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (res.status === 401) { location.href = '/auth/install'; throw new Error('sessão expirada'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { data });
  return data;
}

const BLOCKERS = {
  app_desinstalado: 'App desinstalado.',
  envio_desligado: 'Envio desligado. Ligue em "1. WhatsApp" quando estiver pronta.',
  whatsapp_nao_conectado: 'Conecte o número de WhatsApp da loja para começar.',
  modelo_nao_aprovado: 'O modelo de mensagem ainda não foi aprovado pela Meta.',
};
const SKIP = {
  no_consent: 'sem aceite de marketing', opted_out: 'respondeu SAIR', paused: 'pausado', no_phone: 'sem telefone',
  no_email: 'sem e-mail', weekly_cap: 'já recebeu nesta semana', too_overdue: 'muito atrasado', monthly_limit: 'limite do plano',
};
const WA = { accepted: 'aceito', sent: 'enviado ao WhatsApp', delivered: 'entregue', read: 'lido', failed: 'falhou' };
const STATUS = { sent: ['enviado', ''], converted: ['pago', 'ok'], failed: ['falhou', 'bad'], skipped: ['pulado', 'warn'], pending: ['enviando', 'warn'] };

async function loadMe() {
  me = await api('/api/me');
  const pill = $('#status-pill');
  if (me.import.status === 'running') { pill.className = 'pill warn'; pill.textContent = `Importando… ${me.import.progress ?? ''}`; }
  else if (me.import.status === 'error') { pill.className = 'pill bad'; pill.textContent = 'Erro na importação'; }
  else if (!me.sending_blocker) { pill.className = 'pill ok'; pill.textContent = 'Enviando lembretes'; }
  else { pill.className = 'pill warn'; pill.textContent = 'Envio pausado'; }
  const banner = $('#banner');
  const missing = new URLSearchParams(location.search).get('faltam_escopos');
  const msg = missing ? `Permissões faltando: ${missing}. Reinstale o app para concedê-las.` : BLOCKERS[me.sending_blocker];
  banner.classList.toggle('hidden', !msg);
  banner.textContent = msg || '';
}

// 1. Conectar WhatsApp
async function renderWhatsapp() {
  const w = me.whatsapp;
  const st = w.template_status;
  const stPill = st === 'APPROVED' ? '<span class="pill ok">Aprovado</span>' : st ? `<span class="pill warn">${esc(st)}</span>` : '<span class="pill">não verificado</span>';
  view.innerHTML = `
  <div class="card">
    <h2>Conectar WhatsApp</h2>
    <p class="sub">Use a WhatsApp Business Cloud API da Meta. Você encontra os IDs no Gerenciador do WhatsApp (Meta for Developers → WhatsApp → Configuração da API).</p>
    ${w.connected ? `<p>Número conectado: <b>${esc(w.display_phone ?? w.phone_number_id)}</b></p>` : ''}
    <form id="wa-form">
      <label>ID do número de telefone (Phone number ID)</label><input type="text" name="phone_number_id" value="${esc(w.phone_number_id ?? '')}" required>
      <label>ID da conta do WhatsApp Business (WABA ID)</label><input type="text" name="business_account_id" value="${esc(w.business_account_id ?? '')}" required>
      <label>Token de acesso permanente (usuário do sistema)</label><input type="password" name="access_token" placeholder="${w.connected ? '•••••• (deixe vazio para manter)' : ''}" ${w.connected ? '' : 'required'}>
      <label>Nome do modelo aprovado</label><input type="text" name="template_name" value="${esc(w.template.name)}">
      <div class="row" style="margin-top:16px"><button class="btn">Salvar e verificar</button><span id="wa-msg" class="muted"></span></div>
    </form>
  </div>
  <div class="card">
    <h2>Modelo de mensagem</h2>
    <div class="row">Situação na Meta: ${stPill} <button class="btn secondary" id="check-tpl" ${w.connected ? '' : 'disabled'}>Verificar agora</button></div>
    <p class="small muted">Cadastre o texto da aba "3. Mensagem" como modelo da categoria Marketing, idioma pt_BR. A aprovação costuma levar de minutos a 24h.</p>
  </div>
  <div class="card">
    <h2>Envio automático</h2>
    <div class="row"><label class="switch"><input type="checkbox" id="sending" ${me.sending_enabled ? 'checked' : ''}><span></span></label>
    <span>Enviar lembretes todo dia às 10h</span></div>
    <p class="small muted">Só recebem mensagem clientes que aceitaram comunicações de marketing na loja. Cada mensagem iniciada pela loja tem custo da Meta.</p>
  </div>`;
  $('#wa-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (!f.access_token) delete f.access_token;
    $('#wa-msg').textContent = 'Verificando…';
    try { const r = await api('/api/whatsapp', { method: 'PUT', body: f }); $('#wa-msg').textContent = `Conectado: ${r.display_phone ?? ''}. Modelo: ${r.template_status}`; await loadMe(); renderWhatsapp(); }
    catch (err) { $('#wa-msg').textContent = 'Não foi possível validar: ' + (err.data?.detail || err.message); }
  };
  $('#check-tpl').onclick = async () => { await api('/api/whatsapp/check-template', { method: 'POST' }); await loadMe(); renderWhatsapp(); };
  $('#sending').onchange = async (e) => { await api('/api/settings', { method: 'POST', body: { sending_enabled: e.target.checked } }); await loadMe(); };
}

// 2. Produtos de recompra
async function renderProducts(filter = 'suggested') {
  const rows = await api('/api/products?filter=' + filter);
  view.innerHTML = `
  <div class="card">
    <h2>Produtos de recompra</h2>
    <p class="sub">A IA sugeriu os itens de consumo recorrente. Ligue os que devem gerar lembrete e ajuste os dias, se quiser. O intervalo de cada cliente é a mediana das compras dele; o ajuste vale para quem ainda não tem histórico.</p>
    <div class="row" style="margin-bottom:12px">
      <button class="btn" id="enable-all">Ligar todos os sugeridos</button>
      <button class="btn secondary" id="toggle-filter">${filter === 'all' ? 'Ver só sugeridos' : 'Ver todos os produtos'}</button>
      <button class="btn secondary" id="reclassify">Reclassificar com IA</button>
    </div>
    ${me.import.status === 'running' ? '<p class="muted">Importando pedidos dos últimos 12 meses…</p>' : ''}
    <table><thead><tr><th>Ligado</th><th>Produto</th><th>Intervalo médio na loja</th><th>Clientes que recompram</th><th>Ajustar dias</th></tr></thead><tbody>
    ${rows.map((p) => `<tr data-id="${p.id}">
      <td><label class="switch"><input type="checkbox" class="en" ${p.enabled ? 'checked' : ''}><span></span></label></td>
      <td><b>${esc(p.name)}</b><div class="small muted">${p.ai_suggested ? 'Sugerido' : 'Não sugerido'}${p.ai_source === 'claude' ? ' pela IA' : ''}: ${esc(p.ai_reason ?? '')}</div></td>
      <td>${p.store_median_days ? `${p.store_median_days} dias` : '<span class="muted">sem dados</span>'}</td>
      <td>${p.repeat_buyers} de ${p.buyers}</td>
      <td><input type="number" class="days" min="3" max="365" placeholder="auto" value="${p.interval_override_days ?? ''}"></td>
    </tr>`).join('') || '<tr><td colspan="5" class="muted">Nenhum produto ainda.</td></tr>'}
    </tbody></table>
  </div>`;
  $('#enable-all').onclick = async () => { await api('/api/products/enable-suggested', { method: 'POST' }); renderProducts(filter); };
  $('#toggle-filter').onclick = () => renderProducts(filter === 'all' ? 'suggested' : 'all');
  $('#reclassify').onclick = async (e) => { e.target.disabled = true; e.target.textContent = 'Classificando…'; await api('/api/products/classify', { method: 'POST' }); renderProducts(filter); };
  view.querySelectorAll('tr[data-id]').forEach((tr) => {
    const id = tr.dataset.id;
    $('.en', tr).onchange = (e) => api(`/api/products/${id}`, { method: 'PATCH', body: { enabled: e.target.checked } });
    $('.days', tr).onchange = (e) => api(`/api/products/${id}`, { method: 'PATCH', body: { interval_override_days: e.target.value ? Number(e.target.value) : null } });
  });
}

// 3. Mensagem
async function renderMessage() {
  const m = await api('/api/message');
  view.innerHTML = `
  <div class="card">
    <h2>Mensagem do lembrete</h2>
    <p class="sub">Nesta versão o texto é fixo: é o modelo que a Meta aprova. Variáveis: ${m.variables.map((v) => `<code>{{${v.n}}}</code> ${v.label}`).join(', ')}.</p>
    <label>Texto do modelo (cadastre igual na Meta, categoria ${m.category}, idioma ${esc(m.template.lang)}, nome <code>${esc(m.template.name)}</code>)</label>
    <pre class="card" style="white-space:pre-wrap;margin:0">${esc(m.body)}</pre>
    <label>Prévia</label>
    <div class="bubble">${esc(m.preview)}</div>
    <p class="small muted">Quem responder SAIR deixa de receber automaticamente.</p>
  </div>`;
}

// 4. Fila
async function renderQueue() {
  const rows = await api('/api/queue?days=7');
  view.innerHTML = `
  <div class="card">
    <h2>Próximos lembretes (7 dias)</h2>
    <p class="sub">Enviados 3 dias antes da data prevista de recompra. No máximo 1 lembrete por cliente por semana.</p>
    ${me.allow_manual_run ? '<div class="row" style="margin-bottom:12px"><button class="btn secondary" id="run-now">Rodar envio agora (teste)</button><span id="run-msg" class="small muted"></span></div>' : ''}
    <table><thead><tr><th>Envio</th><th>Cliente</th><th>Produto</th><th>Data prevista</th><th>Situação</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr>
      <td>${date(r.send_at)}</td><td>${esc(r.customer_name ?? '#' + r.customer_id)}</td><td>${esc(r.product_name)}</td><td>${date(r.next_due_at)}</td>
      <td>${r.blocked_reason ? `<span class="pill warn">${esc(SKIP[r.blocked_reason] ?? r.blocked_reason)}</span>` : '<span class="pill ok">na fila</span>'}</td>
      <td><button class="btn secondary pause" data-id="${r.customer_id}" data-paused="${r.paused}">${r.paused ? 'Retomar cliente' : 'Pausar cliente'}</button></td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted">Nenhum lembrete previsto para os próximos dias.</td></tr>'}
    </tbody></table>
  </div>`;
  view.querySelectorAll('.pause').forEach((b) => b.onclick = async () => {
    await api(`/api/customers/${b.dataset.id}/pause`, { method: 'POST', body: { paused: b.dataset.paused !== 'true' } });
    renderQueue();
  });
  const run = $('#run-now');
  if (run) run.onclick = async () => {
    run.disabled = true;
    try { const s = await api('/api/run-now', { method: 'POST' }); $('#run-msg').textContent = s.blocked ? `Bloqueado: ${BLOCKERS[s.blocked] ?? s.blocked}` : `Enviados: ${s.sent}, falhas: ${s.failed}`; }
    finally { run.disabled = false; }
  };
}

// 5. Resultados
async function renderResults() {
  const r = await api('/api/results?days=30');
  view.innerHTML = `
  <div class="kpis">
    <div class="kpi"><div class="v">${r.sent}</div><div class="l">Lembretes enviados (30 dias)</div></div>
    <div class="kpi"><div class="v">${r.paid}</div><div class="l">Carrinhos pagos</div></div>
    <div class="kpi"><div class="v">${(r.conversion_rate * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%</div><div class="l">Conversão</div></div>
    <div class="kpi"><div class="v">${brl(r.revenue)}</div><div class="l">Faturamento recuperado</div></div>
  </div>
  <div class="card" style="margin-top:16px">
    <h2>Últimos lembretes</h2>
    <table><thead><tr><th>Data</th><th>Cliente</th><th>Itens</th><th>Situação</th><th>Valor</th></tr></thead><tbody>
    ${r.recent.map((x) => { const [label, cls] = STATUS[x.status] ?? [x.status, '']; return `<tr>
      <td>${dateTime(x.sent_at)}</td><td>${esc(x.customer_name ?? '#' + x.customer_id)}</td>
      <td>${esc(x.items.map((i) => `${i.quantity}× ${i.name}`).join(', ') || '—')}</td>
      <td><span class="pill ${cls}">${label}</span>${x.wa_status && x.status === 'sent' ? ` <span class="small muted">${esc(WA[x.wa_status] ?? x.wa_status)}</span>` : ''}${x.error ? `<div class="small muted">${esc(x.error.slice(0, 120))}</div>` : ''}</td>
      <td>${x.revenue ? brl(x.revenue) : '—'}</td></tr>`; }).join('') || '<tr><td colspan="5" class="muted">Nenhum lembrete enviado ainda.</td></tr>'}
    </tbody></table>
    <p class="small muted">Um pedido conta como recuperado quando o cliente paga um produto lembrado até 10 dias após a mensagem.</p>
  </div>`;
}

// 6. Plano e uso
async function renderUsage() {
  const u = await api('/api/usage');
  const pct = Math.min(100, Math.round((u.used / u.limit) * 100));
  view.innerHTML = `
  <div class="card">
    <h2>Plano ${esc(u.plan_label)}: ${brl(u.price_brl)}/mês</h2>
    <p class="sub">${u.used} de ${u.limit} mensagens usadas neste mês.</p>
    <div class="meter"><div style="width:${pct}%"></div></div>
    <p class="small muted">Custo estimado da Meta neste mês: ${brl(u.estimated_meta_cost_brl)} (≈ ${brl(u.cost_per_message_brl)} por conversa de marketing iniciada pela loja), já incluso no preço do plano. Ao atingir o limite, os lembretes param até o próximo mês.</p>
  </div>
  <div class="card"><h2>Planos</h2><table><thead><tr><th>Plano</th><th>Mensagens/mês</th><th>Preço</th></tr></thead><tbody>
    ${Object.entries(u.plans).map(([k, p]) => `<tr><td>${esc(p.label)} ${k === u.plan ? '<span class="pill ok">atual</span>' : ''}</td><td>${p.monthlyMessages}</td><td>${brl(p.priceBRL)}</td></tr>`).join('')}
  </tbody></table></div>`;
}

const RENDER = { whatsapp: renderWhatsapp, products: renderProducts, message: renderMessage, queue: renderQueue, results: renderResults, usage: renderUsage };
async function show(tab) {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  history.replaceState(null, '', location.pathname + location.search + '#' + tab);
  view.innerHTML = '<p class="muted">Carregando…</p>';
  try { await loadMe(); await RENDER[tab](); } catch (err) { view.innerHTML = `<div class="card">Erro: ${esc(err.message)}</div>`; }
}
document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => show(b.dataset.tab)));
show((location.hash.slice(1) in RENDER) ? location.hash.slice(1) : 'products');
setInterval(() => { if (me?.import.status === 'running') loadMe().catch(() => {}); }, 5000);
