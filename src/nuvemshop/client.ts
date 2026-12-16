import { config } from '../config.js';
import { LeakyBucket, realClock, type Clock } from './rateLimiter.js';

export class NuvemshopApiError extends Error {
  constructor(public status: number, public body: string, public path: string) {
    super(`Nuvemshop ${status} em ${path}: ${body.slice(0, 300)}`);
  }
}

const buckets = new Map<number, LeakyBucket>();
function bucketFor(storeId: number, clock: Clock) {
  let b = buckets.get(storeId);
  if (!b) {
    b = new LeakyBucket(config.nuvemshop.bucketCapacity, config.nuvemshop.leakPerSecond, clock);
    buckets.set(storeId, b);
  }
  return b;
}

type Query = Record<string, string | number | boolean | undefined>;

export class NuvemshopClient {
  private bucket: LeakyBucket;
  private base: string;

  constructor(
    public readonly storeId: number,
    private accessToken: string,
    private clock: Clock = realClock,
  ) {
    this.bucket = bucketFor(storeId, clock);
    this.base = `${config.nuvemshop.apiBase}/${config.nuvemshop.apiVersion}/${storeId}`;
  }

  private url(path: string, query?: Query): string {
    if (/^https?:\/\//.test(path)) return path; // URL completa vinda do header Link
    const u = new URL(this.base + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    return u.toString();
  }

  async request<T>(method: string, path: string, opts: { query?: Query; body?: unknown } = {}): Promise<{ data: T; headers: Headers }> {
    const url = this.url(path, opts.query);
    for (let attempt = 0; ; attempt++) {
      await this.bucket.acquire();
      const res = await fetch(url, {
        method,
        headers: {
          // Header oficial (CLI @tiendanube/cli): "Authentication: bearer <token>"
          Authentication: `bearer ${this.accessToken}`,
          'User-Agent': config.nuvemshop.userAgent,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      this.bucket.update(res.headers);

      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        let waitMs = Math.min(1000 * 2 ** attempt, 30_000);
        if (res.status === 429) {
          this.bucket.markFull();
          const reset = Number.parseInt(res.headers.get('x-rate-limit-reset') ?? '', 10); // ms até esvaziar
          const limit = Number.parseInt(res.headers.get('x-rate-limit-limit') ?? '', 10);
          if (Number.isFinite(reset)) waitMs = Math.min(Math.max((limit ? reset / limit : reset) * 2 ** attempt, 500), 30_000);
        }
        await this.clock.sleep(waitMs);
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new NuvemshopApiError(res.status, text, path);
      return { data: (text ? JSON.parse(text) : null) as T, headers: res.headers };
    }
  }

  get<T>(path: string, query?: Query) { return this.request<T>('GET', path, { query }).then((r) => r.data); }
  post<T>(path: string, body: unknown) { return this.request<T>('POST', path, { body }).then((r) => r.data); }
  delete<T>(path: string) { return this.request<T>('DELETE', path).then((r) => r.data); }

  /** Paginação por page/per_page seguindo o header Link (rel="next"). */
  async *paginate<T>(path: string, query: Query = {}): AsyncGenerator<T[]> {
    let next: string | null = this.url(path, { per_page: 200, ...query, page: 1 });
    while (next) {
      let res: { data: T[]; headers: Headers };
      try {
        res = await this.request<T[]>('GET', next);
      } catch (err) {
        // A API responde 404 ao pedir página além da última.
        if (err instanceof NuvemshopApiError && err.status === 404) return;
        throw err;
      }
      if (!Array.isArray(res.data) || res.data.length === 0) return;
      yield res.data;
      next = parseNextLink(res.headers.get('link'));
    }
  }
}

export function parseNextLink(link: string | null): string | null {
  if (!link) return null;
  // Não dividir por vírgula: a URL pode conter vírgulas (ex.: fields=id,name).
  for (const m of link.matchAll(/<([^>]+)>\s*;\s*rel="?([^";,]+)"?/g)) if (m[2] === 'next') return m[1];
  return null;
}

/** Nomes vêm localizados ({pt: "...", es: "..."}) ou como string. */
export function localized(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, string>;
    return o.pt ?? o.pt_BR ?? o.es ?? o.en ?? Object.values(o)[0] ?? '';
  }
  return '';
}
