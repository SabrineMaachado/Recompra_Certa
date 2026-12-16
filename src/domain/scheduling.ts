const DAY = 86_400_000;

export interface Candidate {
  customerId: number;
  productId: number;
  productName: string;
  variantId: number | null;
  quantity: number;
  nextDueAt: Date;
  lastPurchaseAt: Date;
  customer: {
    name: string | null;
    email: string | null;
    phone: string | null;
    acceptsMarketing: boolean;
    optedOut: boolean;
    paused: boolean;
  };
  /** Já existe lembrete para este ciclo (cliente x produto x última compra). */
  alreadyReminded: boolean;
}

export interface Rules { leadDays: number; minDaysBetweenReminders: number; maxOverdueDays: number; }

export interface PlannedReminder {
  customerId: number;
  dueAt: Date;
  items: Candidate[];
}

export type SkipReason =
  | 'not_yet' | 'too_overdue' | 'no_consent' | 'opted_out' | 'paused'
  | 'no_phone' | 'no_email' | 'already_reminded' | 'weekly_cap' | 'monthly_limit';

export function sendDate(c: Pick<Candidate, 'nextDueAt'>, leadDays: number): Date {
  return new Date(c.nextDueAt.getTime() - leadDays * DAY);
}

/** Por que um candidato não deve receber lembrete hoje (null = elegível). */
export function ineligibility(c: Candidate, now: Date, rules: Rules): SkipReason | null {
  if (c.alreadyReminded) return 'already_reminded';
  if (sendDate(c, rules.leadDays) > now) return 'not_yet';
  if (now.getTime() - c.nextDueAt.getTime() > rules.maxOverdueDays * DAY) return 'too_overdue';
  if (c.customer.optedOut) return 'opted_out';
  if (!c.customer.acceptsMarketing) return 'no_consent'; // LGPD: só quem aceitou
  if (c.customer.paused) return 'paused';
  if (!c.customer.phone) return 'no_phone';
  if (!c.customer.email) return 'no_email'; // contact_email é obrigatório no Draft Order
  return null;
}

/**
 * Monta os lembretes do dia: agrupa por cliente (um carrinho com todos os itens vencendo),
 * respeita no máximo 1 lembrete por cliente por semana e o limite mensal do plano.
 */
export function planReminders(
  candidates: Candidate[],
  lastSentByCustomer: Map<number, Date>,
  now: Date,
  rules: Rules,
  remainingQuota: number,
): { planned: PlannedReminder[]; skipped: Array<{ candidate: Candidate; reason: SkipReason }> } {
  const skipped: Array<{ candidate: Candidate; reason: SkipReason }> = [];
  const byCustomer = new Map<number, Candidate[]>();

  for (const c of candidates) {
    const reason = ineligibility(c, now, rules);
    if (reason) { if (reason !== 'not_yet' && reason !== 'already_reminded') skipped.push({ candidate: c, reason }); continue; }
    const last = lastSentByCustomer.get(c.customerId);
    if (last && now.getTime() - last.getTime() < rules.minDaysBetweenReminders * DAY) {
      skipped.push({ candidate: c, reason: 'weekly_cap' });
      continue;
    }
    const list = byCustomer.get(c.customerId) ?? [];
    list.push(c);
    byCustomer.set(c.customerId, list);
  }

  const planned = [...byCustomer.entries()]
    .map(([customerId, items]) => ({
      customerId,
      items: items.sort((a, b) => a.nextDueAt.getTime() - b.nextDueAt.getTime()),
      dueAt: new Date(Math.min(...items.map((i) => i.nextDueAt.getTime()))),
    }))
    .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());

  const allowed = planned.slice(0, Math.max(0, remainingQuota));
  for (const p of planned.slice(allowed.length)) for (const c of p.items) skipped.push({ candidate: c, reason: 'monthly_limit' });
  return { planned: allowed, skipped };
}
