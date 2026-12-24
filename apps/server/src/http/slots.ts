/**
 * A few of one caller's requests run at once and the rest wait their turn in memory, where they hold no
 * database connection, so one caller can't take a large share of the pool. Only a full line refuses.
 * Per process, like the rate limits.
 */
export class Slots {
  private readonly running = new Map<string, number>();
  private readonly line = new Map<string, (() => void)[]>();

  constructor(
    private readonly max: number,
    private readonly lineMax: number,
  ) {}

  /** Resolves with a release once a slot is free, or with null when the line is full. */
  async take(key: string): Promise<(() => void) | null> {
    const now = this.running.get(key) ?? 0;
    if (now < this.max) {
      this.running.set(key, now + 1);
    } else {
      const waiting = this.line.get(key) ?? [];
      if (waiting.length >= this.lineMax) return null;
      this.line.set(key, waiting);
      // Whoever leaves hands its slot straight over, so the count stays as it is.
      await new Promise<void>((go) => waiting.push(go));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const waiting = this.line.get(key);
      const next = waiting?.shift();
      if (waiting?.length === 0) this.line.delete(key);
      if (next) return next();
      const left = (this.running.get(key) ?? 1) - 1;
      if (left > 0) this.running.set(key, left);
      else this.running.delete(key);
    };
  }
}
