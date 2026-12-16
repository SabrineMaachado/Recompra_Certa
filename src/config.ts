/**
 * Configuração central. Valores conferidos contra a documentação oficial
 * (ver docs/API-NOTES.md para fontes e datas).
 */
function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  return v;
}
const int = (name: string, fallback: number) => Number.parseInt(process.env[name] ?? String(fallback), 10);

export const config = {
  port: int('PORT', 3000),
  appUrl: env('APP_URL', 'http://localhost:3000').replace(/\/$/, ''),
  databaseUrl: env('DATABASE_URL', 'postgres://localhost:5432/recompra_certa'),
  /** Chave de 32 bytes (hex ou base64) para cifrar tokens em repouso (AES-256-GCM). */
  encryptionKey: env('ENCRYPTION_KEY', ''),
  sessionSecret: env('SESSION_SECRET', ''),

  nuvemshop: {
    appId: env('NUVEMSHOP_APP_ID', ''),
    clientSecret: env('NUVEMSHOP_CLIENT_SECRET', ''),
    /** Domínio que a lojista vê na tela de autorização (BR). */
    authorizeHost: env('NUVEMSHOP_AUTHORIZE_HOST', 'https://www.nuvemshop.com.br'),
    /** Endpoint de troca do code pelo token (oficial: www.tiendanube.com/apps/authorize/token). */
    tokenUrl: env('NUVEMSHOP_TOKEN_URL', 'https://www.tiendanube.com/apps/authorize/token'),
    apiBase: env('NUVEMSHOP_API_BASE', 'https://api.nuvemshop.com.br'),
    /** Versão da API REST (a CLI oficial de dez/2026 usa 2025-03). */
    apiVersion: env('NUVEMSHOP_API_VERSION', '2025-03'),
    /** User-Agent obrigatório: nome do app + contato. */
    userAgent: env('NUVEMSHOP_USER_AGENT', 'Recompra Certa (suporte@exemplo.com.br)'),
    /**
     * Escopos exigidos. ATENÇÃO: Draft Orders usam write_draft_orders (não write_orders),
     * segundo a página oficial de autenticação. Escopos são definidos no Portal de Parceiros.
     */
    requiredScopes: ['read_orders', 'read_customers', 'read_products', 'write_draft_orders'],
    bucketCapacity: int('NUVEMSHOP_BUCKET_CAPACITY', 40),
    leakPerSecond: int('NUVEMSHOP_LEAK_PER_SECOND', 2),
    importMonths: int('IMPORT_MONTHS', 12),
  },

  whatsapp: {
    graphBase: env('WHATSAPP_GRAPH_BASE', 'https://graph.facebook.com'),
    graphVersion: env('WHATSAPP_GRAPH_VERSION', 'v23.0'),
    /** App secret do app Meta: valida X-Hub-Signature-256 dos webhooks. */
    appSecret: env('META_APP_SECRET', ''),
    verifyToken: env('META_WEBHOOK_VERIFY_TOKEN', ''),
    defaultTemplateName: env('WHATSAPP_TEMPLATE_NAME', 'recompra_lembrete'),
    defaultTemplateLang: env('WHATSAPP_TEMPLATE_LANG', 'pt_BR'),
    /** Custo estimado por mensagem de marketing iniciada pela loja (BRL). Ajuste pela tabela da Meta. */
    costPerMessageBRL: Number(process.env.META_COST_PER_MESSAGE_BRL ?? '0.40'),
  },

  rules: {
    leadDays: int('LEAD_DAYS', 3),
    minDaysBetweenReminders: int('MIN_DAYS_BETWEEN_REMINDERS', 7),
    /** Não lembrar quem já passou muito da data prevista (provável abandono). */
    maxOverdueDays: int('MAX_OVERDUE_DAYS', 14),
    attributionDays: int('ATTRIBUTION_DAYS', 10),
    minIntervalDays: 3,
    maxIntervalDays: 365,
  },

  classifier: {
    model: env('CLAUDE_MODEL', 'claude-opus-5-5'),
    enabled: (process.env.AI_CLASSIFIER ?? 'auto') !== 'off',
  },

  cronSchedule: env('DAILY_CRON', '0 10 * * *'),
  cronTimezone: env('CRON_TZ', 'America/Sao_Paulo'),
  allowManualRun: process.env.ALLOW_MANUAL_RUN === 'true',

  plans: {
    starter: { label: 'Inicial', monthlyMessages: 300, priceBRL: 99 },
    growth: { label: 'Crescimento', monthlyMessages: 1000, priceBRL: 249 },
    pro: { label: 'Pro', monthlyMessages: 3000, priceBRL: 599 },
  } as Record<string, { label: string; monthlyMessages: number; priceBRL: number }>,
};

/** Texto do modelo fixo (MVP) a ser cadastrado e aprovado na Meta. {{1}} nome, {{2}} produto, {{3}} link. */
export const TEMPLATE_BODY =
  'Oi, {{1}}! Pelo seu histórico, seu {{2}} deve estar acabando. ' +
  'Deixamos o carrinho pronto pra você, é só pagar com Pix: {{3}} ' +
  'Responda SAIR para não receber mais lembretes.';
