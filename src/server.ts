import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cron from 'node-cron';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { authRouter } from './routes/auth.js';
import { webhooksRouter } from './routes/webhooks.js';
import { apiRouter } from './routes/api.js';
import { runDaily } from './jobs/daily.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Guarda o corpo bruto: as assinaturas HMAC (Nuvemshop e Meta) são calculadas sobre ele.
  app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { (req as any).rawBody = buf; } }));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.use(authRouter);
  app.use(webhooksRouter);
  app.use(apiRouter);
  const here = path.dirname(fileURLToPath(import.meta.url));
  app.use(express.static(path.join(here, '../public')));
  return app;
}

function checkConfig() {
  const missing = [
    ['NUVEMSHOP_APP_ID', config.nuvemshop.appId], ['NUVEMSHOP_CLIENT_SECRET', config.nuvemshop.clientSecret],
    ['ENCRYPTION_KEY', config.encryptionKey], ['SESSION_SECRET', config.sessionSecret],
    ['META_APP_SECRET', config.whatsapp.appSecret], ['META_WEBHOOK_VERIFY_TOKEN', config.whatsapp.verifyToken],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) console.warn(`[config] variáveis ausentes: ${missing.join(', ')}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  checkConfig();
  await migrate();
  createApp().listen(config.port, () => console.log(`Recompra Certa ouvindo em ${config.appUrl} (porta ${config.port})`));
  cron.schedule(config.cronSchedule, () => { runDaily().catch((err) => console.error('[cron]', err)); }, { timezone: config.cronTimezone });
}
