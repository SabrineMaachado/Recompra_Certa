import crypto from 'node:crypto';
import { Router } from 'express';
import { query } from '../db/pool.js';
import { encrypt, safeEqual, signSession } from '../lib/crypto.js';
import { authorizeUrl, exchangeCode, missingScopes } from '../nuvemshop/oauth.js';
import { NuvemshopClient } from '../nuvemshop/client.js';
import { registerWebhooks } from '../nuvemshop/webhooks.js';
import { importStore } from '../services/importer.js';

export const authRouter = Router();

function cookie(req: any, name: string): string | undefined {
  const raw = (req.headers.cookie as string | undefined) ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}
export { cookie as readCookie };

const secure = () => (process.env.APP_URL ?? '').startsWith('https://');
const cookieOpts = (maxAgeMs: number) => ({ httpOnly: true, secure: secure(), sameSite: 'lax' as const, maxAge: maxAgeMs, path: '/' });

/** Início: URL do app no Portal de Parceiros. Se já instalado, a Nuvemshop devolve direto com code. */
authRouter.get('/auth/install', (_req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('rc_state', state, cookieOpts(10 * 60_000));
  res.redirect(authorizeUrl(state));
});

/** URL de redirecionamento cadastrada no Portal de Parceiros. */
authRouter.get('/auth/callback', async (req, res) => {
  const code = String(req.query.code ?? '');
  if (!code) return res.status(400).send('Parâmetro code ausente.');
  // Instalação iniciada na loja de apps não traz o nosso state: só validamos quando ambos existem.
  const state = req.query.state ? String(req.query.state) : undefined;
  const expected = cookie(req, 'rc_state');
  if (state && expected && !safeEqual(state, expected)) return res.status(400).send('State inválido.');

  try {
    const token = await exchangeCode(code);
    const storeId = Number(token.user_id);
    const missing = missingScopes(token.scope ?? '');
    await query(
      `INSERT INTO stores (id, access_token_enc, scope, installed_at)
       VALUES ($1,$2,$3, now())
       ON CONFLICT (id) DO UPDATE SET access_token_enc=EXCLUDED.access_token_enc, scope=EXCLUDED.scope,
         uninstalled_at=NULL, installed_at=CASE WHEN stores.uninstalled_at IS NOT NULL THEN now() ELSE stores.installed_at END`,
      [storeId, encrypt(token.access_token), token.scope ?? ''],
    );
    const client = new NuvemshopClient(storeId, token.access_token);
    await registerWebhooks(client).catch((err) => console.error('[auth] falha ao registrar webhooks:', err.message));

    const { rows } = await query<{ import_status: string }>('SELECT import_status FROM stores WHERE id=$1', [storeId]);
    if (rows[0]?.import_status !== 'done' && rows[0]?.import_status !== 'running') void importStore(storeId);

    res.clearCookie('rc_state');
    res.cookie('rc_session', signSession(storeId), cookieOpts(12 * 3600_000));
    res.redirect(missing.length ? `/?faltam_escopos=${missing.join(',')}` : '/');
  } catch (err: any) {
    console.error('[auth]', err);
    res.status(502).send('Não foi possível concluir a instalação. Tente novamente pela loja de apps.');
  }
});
