import { describe, expect, it } from "vitest";
import { captureKey } from "../apps/capture-ticket.js";
import {
  PROGRESS_TICKET_TTL_MS,
  progressKey,
  signProgressTicket,
  verifyProgressTicket,
  type ProgressClaims,
} from "./progress-ticket.js";

/** KOBE-985: the server's signed name for one allowed connector call, for its progress reports. */
const key = progressKey("s".repeat(48));
const claims: ProgressClaims = {
  teamId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  sandboxId: "sb-1",
  threadId: "33333333-3333-4333-8333-333333333333",
  runId: "44444444-4444-4444-8444-444444444444",
  connectorId: "55555555-5555-4555-8555-555555555555",
  tool: "search",
  piName: "mcp__jira__search",
  inputSha256: "a".repeat(64),
};
const now = new Date("2026-12-16T10:00:00Z");

describe("progress tickets", () => {
  it("round-trips the claims until they expire", () => {
    const ticket = signProgressTicket(key, claims, now);
    expect(verifyProgressTicket(key, ticket, now)).toEqual(claims);
    const late = new Date(now.getTime() + PROGRESS_TICKET_TTL_MS + 1);
    expect(verifyProgressTicket(key, ticket, late)).toBeUndefined();
  });

  it("refuses another key (a capture ticket's too), a changed payload and junk", () => {
    const ticket = signProgressTicket(key, claims, now);
    expect(verifyProgressTicket(progressKey("t".repeat(48)), ticket, now)).toBeUndefined();
    expect(verifyProgressTicket(captureKey("s".repeat(48)), ticket, now)).toBeUndefined();
    const [, mac] = ticket.split(".") as [string, string];
    const forged = Buffer.from(
      JSON.stringify({ claims: { ...claims, runId: claims.teamId }, exp: now.getTime() + 1000 }),
    ).toString("base64url");
    expect(verifyProgressTicket(key, `${forged}.${mac}`, now)).toBeUndefined();
    for (const junk of ["", "a", "a.b.c", "x".repeat(5000)]) {
      expect(verifyProgressTicket(key, junk, now)).toBeUndefined();
    }
  });
});
