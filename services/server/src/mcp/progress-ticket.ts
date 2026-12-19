import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Progress tickets (KOBE-985, MCP-3). Every allowed connector call carries one: an HMAC over who
 * called (team, user, sandbox), where (thread, run) and what (connector, tool, Pi name, canonical
 * input digest). mcp-proxy sends it back with the call's progress and to ask whether the run goes
 * on; only a valid, unexpired ticket that matches the reporting sandbox and connector is heard.
 * A sandbox has neither the internal key nor this key, so it can neither report nor forge one.
 */
export const PROGRESS_TICKET_TTL_MS = 15 * 60_000;
const MAX_TICKET_LENGTH = 4096;
const PURPOSE = "kaiju.mcp.progress-ticket.v1";

const claimsSchema = z.strictObject({
  teamId: z.uuid(),
  userId: z.uuid(),
  sandboxId: z.string().min(1).max(256),
  threadId: z.uuid(),
  runId: z.uuid(),
  connectorId: z.uuid(),
  tool: z.string().min(1).max(128),
  piName: z.string().min(1).max(256),
  inputSha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ProgressClaims = z.infer<typeof claimsSchema>;

const envelopeSchema = z.strictObject({ claims: claimsSchema, exp: z.number().int() });

/** The ticket key, derived from the server's own secret for this purpose only. */
export function progressKey(secret: string): Buffer {
  return createHmac("sha256", secret).update(PURPOSE).digest();
}

const mac = (key: Buffer, body: string) => createHmac("sha256", key).update(body).digest();

export function signProgressTicket(key: Buffer, claims: ProgressClaims, now: Date): string {
  const body = Buffer.from(
    JSON.stringify({ claims, exp: now.getTime() + PROGRESS_TICKET_TTL_MS }),
  ).toString("base64url");
  return `${body}.${mac(key, body).toString("base64url")}`;
}

export function verifyProgressTicket(
  key: Buffer,
  ticket: string,
  now: Date,
): ProgressClaims | undefined {
  if (ticket.length > MAX_TICKET_LENGTH) return undefined;
  const parts = ticket.split(".");
  if (parts.length !== 2) return undefined;
  const [body, sig] = parts as [string, string];
  const expected = mac(key, body);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  try {
    const parsed = envelopeSchema.safeParse(JSON.parse(Buffer.from(body, "base64url").toString()));
    if (!parsed.success || parsed.data.exp < now.getTime()) return undefined;
    return parsed.data.claims;
  } catch {
    return undefined;
  }
}
