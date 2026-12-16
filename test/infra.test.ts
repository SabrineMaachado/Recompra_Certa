import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LeakyBucket, type Clock } from '../src/nuvemshop/rateLimiter.js';
import { parseNextLink } from '../src/nuvemshop/client.js';
import { verifyMetaSignature, verifyNuvemshopHmac } from '../src/lib/crypto.js';
import { missingScopes } from '../src/nuvemshop/oauth.js';
import { pickVariant } from '../src/services/reminders.js';
import { heuristicIsRecurring } from '../src/services/classifier.js';

function fakeClock(): Clock & { t: number; slept: number } {
  const c = { t: 0, slept: 0, now: () => c.t, sleep: async (ms: number) => { c.t += ms; c.slept += ms; } };
  return c;
}

describe('balde furado', () => {
  it('deixa passar até a capacidade e depois espera no ritmo de 2/s', async () => {
    const clock = fakeClock();
    const b = new LeakyBucket(40, 2, clock, 2);
    for (let i = 0; i < 38; i++) await b.acquire();
    expect(clock.slept).toBe(0);
    await b.acquire();
    expect(clock.slept).toBe(500);
    for (let i = 0; i < 4; i++) await b.acquire();
    expect(clock.slept).toBe(2500);
  });
  it('sincroniza com os headers', async () => {
    const clock = fakeClock();
    const b = new LeakyBucket(40, 2, clock, 2);
    b.update(new Headers({ 'x-rate-limit-limit': '40', 'x-rate-limit-remaining': '2' }));
    await b.acquire();
    expect(clock.slept).toBeGreaterThan(0);
  });
});

describe('assinaturas', () => {
  const body = Buffer.from('{"store_id":1,"event":"order/paid","id":2}');
  const mac = crypto.createHmac('sha256', 's3cr3t').update(body);
  it('Nuvemshop aceita hex e base64 e rejeita chave errada', () => {
    const digest = mac.digest();
    expect(verifyNuvemshopHmac(body, digest.toString('hex'), 's3cr3t')).toBe(true);
    expect(verifyNuvemshopHmac(body, digest.toString('base64'), 's3cr3t')).toBe(true);
    expect(verifyNuvemshopHmac(body, digest.toString('hex'), 'outro')).toBe(false);
    expect(verifyNuvemshopHmac(body, undefined, 's3cr3t')).toBe(false);
  });
  it('Meta X-Hub-Signature-256', () => {
    const sig = 'sha256=' + crypto.createHmac('sha256', 'app').update(body).digest('hex');
    expect(verifyMetaSignature(body, sig, 'app')).toBe(true);
    expect(verifyMetaSignature(body, sig, 'x')).toBe(false);
  });
});

describe('Nuvemshop', () => {
  it('lê o próximo link de paginação', () => {
    const link = '<https://api.nuvemshop.com.br/2025-03/1/orders?page=2&per_page=200>; rel="next", <https://api.nuvemshop.com.br/2025-03/1/orders?page=9>; rel="last"';
    expect(parseNextLink(link)).toBe('https://api.nuvemshop.com.br/2025-03/1/orders?page=2&per_page=200');
    expect(parseNextLink('<x>; rel="last"')).toBeNull();
    expect(parseNextLink('<https://a/p?page=2&fields=id,name>; rel="next", <https://a/p?page=5&fields=id,name>; rel="last"')).toBe('https://a/p?page=2&fields=id,name');
  });
  it('detecta escopos faltando (write implica read)', () => {
    expect(missingScopes('read_orders,read_customers,read_products,write_draft_orders')).toEqual([]);
    expect(missingScopes('read_orders,read_customers,read_products,write_orders')).toEqual(['write_draft_orders']);
  });
  it('escolhe a mesma variante com estoque', () => {
    const vs = [{ id: 1, price: '10', stock: 0, stock_management: true }, { id: 2, price: '10', stock: null }];
    expect(pickVariant(vs, 2)?.id).toBe(2);
    expect(pickVariant(vs, 1)).toBeNull();      // sem estoque
    expect(pickVariant(vs, 99)).toBeNull();     // sumiu e há várias: não adivinha
    expect(pickVariant([{ id: 5, price: '1', stock: 3 }], 99)?.id).toBe(5);
  });
  it('heurística de recompra', () => {
    expect(heuristicIsRecurring('Ração Golden Adulto 15kg', ['Cães']).recurring).toBe(true);
    expect(heuristicIsRecurring('Coleira de couro', ['Acessórios']).recurring).toBe(false);
  });
});
