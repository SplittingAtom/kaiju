/**
 * Per-pod memory of upstreams that speak only the legacy (2025-era) protocol (KOBE-1011), so a
 * call to one skips the `server/discover` probe that would fail anyway. Only legacy verdicts are
 * kept: a stale one is harmless (the `initialize` it leads to is refused by a server that went
 * modern-only, before any tool runs, and the session then negotiates afresh), while a modern
 * verdict would need the server's `server/discover` result per authorization context (MCP-1b
 * stores the era per connector instead). Keyed by the upstream URL; bounded in size and age.
 */
export const DEFAULT_LEGACY_VERDICT_TTL_MS = 10 * 60_000;
/** Most upstream URLs remembered; the oldest is forgotten first. */
export const MAX_LEGACY_VERDICTS = 512;

export class LegacyVerdicts {
  private readonly until = new Map<string, number>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  has(url: string): boolean {
    const expires = this.until.get(url);
    if (expires === undefined) return false;
    if (expires > this.now()) return true;
    this.until.delete(url);
    return false;
  }

  remember(url: string): void {
    if (this.ttlMs <= 0) return;
    this.until.delete(url);
    if (this.until.size >= MAX_LEGACY_VERDICTS) {
      const oldest = this.until.keys().next();
      if (!oldest.done) this.until.delete(oldest.value);
    }
    this.until.set(url, this.now() + this.ttlMs);
  }

  forget(url: string): void {
    this.until.delete(url);
  }
}
