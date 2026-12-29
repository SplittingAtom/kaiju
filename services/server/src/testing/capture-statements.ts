import pg from "pg";

/** A statement a pg client sent: its pool's application name and the SQL, whitespace collapsed. */
export interface SentStatement {
  readonly app: string;
  readonly text: string;
}

/**
 * Every statement any pg client sends while `fn` runs (KOBE-1152/1154): round trips are the cost
 * of a send on a real install, so tests pin how many it takes and which ones.
 */
export async function captureStatements(fn: () => Promise<void>): Promise<SentStatement[]> {
  const seen: SentStatement[] = [];
  const original = pg.Client.prototype.query;
  const patched = function (this: pg.Client, ...args: unknown[]) {
    const [first] = args;
    const text =
      typeof first === "string"
        ? first
        : first && typeof first === "object" && "text" in first
          ? String((first as { text: unknown }).text)
          : "";
    const app = (this as unknown as { connectionParameters?: { application_name?: string } })
      .connectionParameters?.application_name;
    seen.push({ app: app ?? "", text: text.replace(/\s+/g, " ").trim() });
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  };
  pg.Client.prototype.query = patched as typeof original;
  try {
    await fn();
  } finally {
    pg.Client.prototype.query = original;
  }
  return seen;
}
