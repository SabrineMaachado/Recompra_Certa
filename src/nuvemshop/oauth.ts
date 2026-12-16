import { config } from '../config.js';

export function authorizeUrl(state: string): string {
  return `${config.nuvemshop.authorizeHost}/apps/${config.nuvemshop.appId}/authorize?state=${encodeURIComponent(state)}`;
}

export interface TokenResponse { access_token: string; token_type: string; scope: string; user_id: number; }

/** Troca o code pelo token permanente. user_id = store_id. O token não expira. */
export async function exchangeCode(code: string): Promise<TokenResponse> {
  const res = await fetch(config.nuvemshop.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': config.nuvemshop.userAgent },
    body: JSON.stringify({
      client_id: config.nuvemshop.appId,
      client_secret: config.nuvemshop.clientSecret,
      grant_type: 'authorization_code',
      code,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string; error_description?: string };
  if (!res.ok || !data.access_token || !data.user_id) {
    throw new Error(`Falha no OAuth Nuvemshop: ${data.error_description ?? data.error ?? res.status}`);
  }
  return data as TokenResponse;
}

export function missingScopes(granted: string): string[] {
  const set = new Set(granted.split(/[,\s]+/).filter(Boolean));
  // write_* implica read_* correspondente
  for (const s of [...set]) if (s.startsWith('write_')) set.add(s.replace('write_', 'read_'));
  return config.nuvemshop.requiredScopes.filter((s) => !set.has(s));
}
