import crypto from 'node:crypto';
import { config } from '../config.js';

function key(): Buffer {
  const raw = config.encryptionKey;
  const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (buf.length !== 32) throw new Error('ENCRYPTION_KEY deve ter 32 bytes (64 hex ou base64)');
  return buf;
}

/** AES-256-GCM. Formato: v1.<iv>.<tag>.<ciphertext> (base64url). */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), enc].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function decrypt(payload: string): string {
  const [v, iv, tag, enc] = payload.split('.');
  if (v !== 'v1') throw new Error('Formato de segredo desconhecido');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(enc, 'base64url')), decipher.final()]).toString('utf8');
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Webhooks Nuvemshop: header x-linkedstore-hmac-sha256 = HMAC-SHA256(corpo bruto, client secret).
 * A documentação/SDKs divergem quanto à codificação (hex vs base64): aceitamos as duas.
 */
export function verifyNuvemshopHmac(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const mac = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const given = header.trim();
  return safeEqual(given.toLowerCase(), mac.toString('hex')) || safeEqual(given, mac.toString('base64'));
}

/** Webhooks Meta: X-Hub-Signature-256 = "sha256=" + hex(HMAC-SHA256(corpo bruto, app secret)). */
export function verifyMetaSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !appSecret) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return safeEqual(header.trim(), expected);
}

/** Sessão do painel: cookie assinado "storeId.expiraEm.assinatura". */
export function signSession(storeId: number, ttlSeconds = 60 * 60 * 12): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const body = `${storeId}.${exp}`;
  const sig = crypto.createHmac('sha256', config.sessionSecret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function readSession(token: string | undefined): number | null {
  if (!token || !config.sessionSecret) return null;
  const [id, exp, sig] = token.split('.');
  if (!id || !exp || !sig) return null;
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(`${id}.${exp}`).digest('base64url');
  if (!safeEqual(sig, expected) || Number(exp) < Date.now() / 1000) return null;
  return Number(id);
}
