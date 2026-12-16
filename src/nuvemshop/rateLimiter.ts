/**
 * Balde furado (leaky bucket) por loja: capacidade 40, escoa 2 req/s.
 * O estado local é corrigido pelos headers x-rate-limit-limit / x-rate-limit-remaining,
 * e x-rate-limit-reset (ms até esvaziar) orienta a espera após um 429.
 */
export interface Clock { now(): number; sleep(ms: number): Promise<void>; }
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

export class LeakyBucket {
  private level = 0;
  private last: number;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private capacity = 40,
    private leakPerSecond = 2,
    private clock: Clock = realClock,
    /** Folga para não encostar no limite (requisições concorrentes de outros processos). */
    private headroom = 2,
  ) {
    this.last = clock.now();
  }

  private drain() {
    const now = this.clock.now();
    this.level = Math.max(0, this.level - ((now - this.last) / 1000) * this.leakPerSecond);
    this.last = now;
  }

  /** Aguarda vaga no balde. Chamadas são serializadas por loja. */
  acquire(): Promise<void> {
    const run = async () => {
      this.drain();
      const max = this.capacity - this.headroom;
      if (this.level + 1 > max) {
        const waitMs = ((this.level + 1 - max) / this.leakPerSecond) * 1000;
        await this.clock.sleep(Math.ceil(waitMs));
        this.drain();
      }
      this.level += 1;
    };
    const next = this.chain.then(run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Sincroniza com os headers da resposta. */
  update(headers: { get(name: string): string | null }) {
    const limit = Number.parseInt(headers.get('x-rate-limit-limit') ?? '', 10);
    const remaining = Number.parseInt(headers.get('x-rate-limit-remaining') ?? '', 10);
    if (Number.isFinite(limit) && Number.isFinite(remaining)) {
      this.drain();
      this.capacity = limit;
      this.level = Math.max(0, limit - remaining);
    }
  }

  /** Após 429: considera o balde cheio. */
  markFull() {
    this.drain();
    this.level = this.capacity;
  }

  get currentLevel() { this.drain(); return this.level; }
}
