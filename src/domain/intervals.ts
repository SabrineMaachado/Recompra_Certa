const DAY = 86_400_000;

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Dias entre compras consecutivas; compras no mesmo dia contam como uma. */
export function purchaseIntervals(dates: Date[]): number[] {
  const days = [...new Set(dates.map((d) => Math.floor(d.getTime() / DAY)))].sort((a, b) => a - b);
  const out: number[] = [];
  for (let i = 1; i < days.length; i++) out.push(days[i] - days[i - 1]);
  return out;
}

export interface IntervalBounds { min: number; max: number; }

/** Remove intervalos absurdos (ex.: compra repetida por engano, ou cliente que sumiu um ano). */
export function saneIntervals(intervals: number[], b: IntervalBounds): number[] {
  return intervals.filter((d) => d >= b.min && d <= b.max);
}

export interface IntervalDecision { days: number | null; source: 'customer' | 'override' | 'product' | null; }

/**
 * Regra: mediana dos intervalos do próprio cliente; sem histórico dele,
 * o ajuste manual da lojista; sem ajuste, a mediana do produto na loja.
 */
export function decideInterval(customerIntervals: number[], overrideDays: number | null, productMedian: number | null): IntervalDecision {
  const own = median(customerIntervals);
  if (own !== null) return { days: own, source: 'customer' };
  if (overrideDays) return { days: overrideDays, source: 'override' };
  if (productMedian !== null) return { days: productMedian, source: 'product' };
  return { days: null, source: null };
}

export function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + Math.round(days * DAY));
}
