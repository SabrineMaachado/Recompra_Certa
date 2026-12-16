import { describe, expect, it } from 'vitest';
import { decideInterval, median, purchaseIntervals, saneIntervals } from '../src/domain/intervals.js';
import { brPhoneVariants, normalizePhone } from '../src/domain/phone.js';
import { planReminders, type Candidate } from '../src/domain/scheduling.js';
import { isOptOut, productLabel, renderPreview, splitName, templateParams } from '../src/domain/message.js';

const d = (s: string) => new Date(s + 'T12:00:00Z');

describe('intervalos', () => {
  it('mediana par e ímpar', () => {
    expect(median([30, 10, 20])).toBe(20);
    expect(median([10, 20, 30, 40])).toBe(25);
    expect(median([])).toBeNull();
  });
  it('compras no mesmo dia contam uma vez', () => {
    expect(purchaseIntervals([d('2026-01-01'), d('2026-01-01'), d('2026-01-31'), d('2026-03-02')])).toEqual([30, 30]);
  });
  it('descarta intervalos fora dos limites', () => {
    expect(saneIntervals([1, 30, 400], { min: 3, max: 365 })).toEqual([30]);
  });
  it('prioriza cliente, depois ajuste da lojista, depois mediana da loja', () => {
    expect(decideInterval([28, 32], 45, 30)).toEqual({ days: 30, source: 'customer' });
    expect(decideInterval([], 45, 30)).toEqual({ days: 45, source: 'override' });
    expect(decideInterval([], null, 30)).toEqual({ days: 30, source: 'product' });
    expect(decideInterval([], null, null)).toEqual({ days: null, source: null });
  });
});

describe('telefone', () => {
  it('normaliza formatos brasileiros', () => {
    expect(normalizePhone('(11) 98765-4321')).toBe('5511987654321');
    expect(normalizePhone('+55 11 98765-4321')).toBe('5511987654321');
    expect(normalizePhone('011 98765 4321')).toBe('5511987654321');
    expect(normalizePhone('1133334444')).toBe('551133334444');
    expect(normalizePhone('123')).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });
  it('variantes com e sem 9º dígito', () => {
    expect(brPhoneVariants('5511987654321')).toEqual(['5511987654321', '551187654321']);
    expect(brPhoneVariants('551187654321')).toEqual(['551187654321', '5511987654321']);
  });
});

describe('mensagem', () => {
  it('monta parâmetros e prévia', () => {
    const p = templateParams('MARIA da silva', ['Ração 10kg', 'Petisco'], 'https://x/checkout');
    expect(p).toEqual(['Maria', 'Ração 10kg e mais 1 item', 'https://x/checkout']);
    expect(renderPreview(p)).toContain('Oi, Maria! Pelo seu histórico, seu Ração 10kg e mais 1 item');
    expect(productLabel(['a', 'b', 'c'])).toBe('a e mais 2 itens');
  });
  it('separa nome para o Draft Order', () => {
    expect(splitName('Ana Paula Lima')).toEqual({ first: 'Ana', last: 'Paula Lima' });
    expect(splitName('Ana')).toEqual({ first: 'Ana', last: '-' });
  });
  it('reconhece SAIR', () => {
    for (const t of ['SAIR', 'sair', ' Sair! ', 'PARAR', 'stop']) expect(isOptOut(t)).toBe(true);
    for (const t of ['quero sair da dieta', 'oi', '', null]) expect(isOptOut(t as any)).toBe(false);
  });
});

describe('agendamento', () => {
  const rules = { leadDays: 3, minDaysBetweenReminders: 7, maxOverdueDays: 14 };
  const now = d('2026-06-10');
  const base = (over: Partial<Candidate> & { customerId: number; productId: number; nextDueAt: Date }): Candidate => ({
    productName: 'P' + over.productId, variantId: 1, quantity: 1, lastPurchaseAt: d('2026-05-10'), alreadyReminded: false,
    ...over,
    customer: { name: 'Ana', email: 'a@x.com', phone: '5511987654321', acceptsMarketing: true, optedOut: false, paused: false, ...(over.customer ?? {}) },
  });

  it('envia 3 dias antes e agrupa produtos do mesmo cliente', () => {
    const { planned } = planReminders([
      base({ customerId: 1, productId: 10, nextDueAt: d('2026-06-13') }),
      base({ customerId: 1, productId: 11, nextDueAt: d('2026-06-12') }),
      base({ customerId: 2, productId: 10, nextDueAt: d('2026-06-14') }), // envio só em 11/06
    ], new Map(), now, rules, 100);
    expect(planned).toHaveLength(1);
    expect(planned[0].items.map((i) => i.productId)).toEqual([11, 10]);
  });

  it('respeita consentimento, SAIR, pausa, telefone e e-mail', () => {
    const due = d('2026-06-12');
    const { planned, skipped } = planReminders([
      base({ customerId: 1, productId: 1, nextDueAt: due, customer: { acceptsMarketing: false } as any }),
      base({ customerId: 2, productId: 1, nextDueAt: due, customer: { optedOut: true } as any }),
      base({ customerId: 3, productId: 1, nextDueAt: due, customer: { paused: true } as any }),
      base({ customerId: 4, productId: 1, nextDueAt: due, customer: { phone: null } as any }),
      base({ customerId: 5, productId: 1, nextDueAt: due, customer: { email: null } as any }),
    ], new Map(), now, rules, 100);
    expect(planned).toHaveLength(0);
    expect(skipped.map((s) => s.reason)).toEqual(['no_consent', 'opted_out', 'paused', 'no_phone', 'no_email']);
  });

  it('no máximo 1 lembrete por cliente por semana', () => {
    const last = new Map([[1, d('2026-06-05')], [2, d('2026-06-01')]]);
    const { planned, skipped } = planReminders([
      base({ customerId: 1, productId: 1, nextDueAt: d('2026-06-12') }),
      base({ customerId: 2, productId: 1, nextDueAt: d('2026-06-12') }),
    ], last, now, rules, 100);
    expect(planned.map((p) => p.customerId)).toEqual([2]);
    expect(skipped[0].reason).toBe('weekly_cap');
  });

  it('não repete ciclo já lembrado, ignora muito atrasados e corta no limite do plano', () => {
    const { planned, skipped } = planReminders([
      base({ customerId: 1, productId: 1, nextDueAt: d('2026-06-12'), alreadyReminded: true }),
      base({ customerId: 2, productId: 1, nextDueAt: d('2026-05-20') }),
      base({ customerId: 3, productId: 1, nextDueAt: d('2026-06-11') }),
      base({ customerId: 4, productId: 1, nextDueAt: d('2026-06-12') }),
    ], new Map(), now, rules, 1);
    expect(planned.map((p) => p.customerId)).toEqual([3]);
    expect(skipped.map((s) => s.reason).sort()).toEqual(['monthly_limit', 'too_overdue']);
  });
});
