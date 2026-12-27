import { describe, expect, it, vi } from "vitest";
import type { KaijuTx } from "@kaiju/db";
import type { SiteCredentialFact } from "../connectors/site-credential-store.js";
import { resolveForStart } from "./lifecycle.js";
import type { RunAgentResolver } from "./seams.js";
import { prefetchSiteFacts, prefetchedFactsFor, withSiteCredentialFacts } from "./site-facts.js";
import type { RunRow, ThreadRow } from "./store.js";

const FACT: SiteCredentialFact = {
  connectorId: "c1",
  kind: "api_key",
  expiresAt: null,
  urlSha256: "abc",
};

const thread = (over: Partial<ThreadRow> = {}): ThreadRow => ({
  id: "t1",
  ownerUserId: "u1",
  status: "idle",
  leafEntryId: null,
  agentScope: null,
  agentId: null,
  agentVersion: null,
  deletedAt: null,
  modelAlias: null,
  projectId: null,
  ...over,
});

const run = {
  id: "r1",
  teamId: "team",
  trigger: "user",
  approvalMode: "ask-on-write",
  input: "hi",
};

/** A resolver as deps/runs.ts builds it: the Site facts wrapper around a base that records input. */
function resolverWith(read: (userId: string) => Promise<SiteCredentialFact[]>) {
  const seen: unknown[] = [];
  const base: RunAgentResolver = {
    resolve: async (_tx, input) => {
      seen.push(input.siteCredentialFacts);
      return { ok: true, agent: null, approvalMode: input.approvalMode };
    },
  };
  return { agents: withSiteCredentialFacts(base, read), seen };
}

const tx = {} as KaijuTx;

describe("Site facts read ahead of the run-start transaction (KOBE-1152)", () => {
  it("starts the read at once and never rejects", async () => {
    const read = vi.fn(async () => [FACT]);
    const pre = prefetchSiteFacts(read, "u1");
    expect(read).toHaveBeenCalledWith("u1");
    await expect(pre?.facts).resolves.toEqual([FACT]);
    const failing = prefetchSiteFacts(() => Promise.reject(new Error("pool down")), "u1");
    await expect(failing?.facts).resolves.toBeUndefined();
    const throwing = prefetchSiteFacts(() => {
      throw new Error("sync");
    }, "u1");
    await expect(throwing?.facts).resolves.toBeUndefined();
    expect(prefetchSiteFacts(undefined, "u1")).toBeUndefined();
  });

  it("applies only to the reader's own threads, never to a skill eval's", async () => {
    const pre = prefetchSiteFacts(async () => [FACT], "u1");
    expect(await prefetchedFactsFor(pre, thread())).toEqual([FACT]);
    expect(await prefetchedFactsFor(pre, thread({ ownerUserId: "u2" }))).toBeUndefined();
    expect(await prefetchedFactsFor(pre, thread({ skillEval: true }))).toBeUndefined();
    expect(await prefetchedFactsFor(undefined, thread())).toBeUndefined();
  });

  it("resolves the run start with the prefetched facts: no read inside the transaction", async () => {
    const inside = vi.fn(async () => [] as SiteCredentialFact[]);
    const { agents, seen } = resolverWith(inside);
    const pre = prefetchSiteFacts(async () => [FACT], "u1");
    const resolved = await resolveForStart(tx, agents, thread(), run as RunRow, pre);
    expect(resolved.ok).toBe(true);
    expect(seen).toEqual([[FACT]]);
    expect(inside).not.toHaveBeenCalled();
  });

  it("falls back to the read inside when the prefetch failed or is for someone else", async () => {
    const inside = vi.fn(async () => [FACT]);
    const { agents, seen } = resolverWith(inside);
    const failed = prefetchSiteFacts(() => Promise.reject(new Error("x")), "u1");
    await resolveForStart(tx, agents, thread(), run as RunRow, failed);
    const other = prefetchSiteFacts(async () => [], "u2");
    await resolveForStart(tx, agents, thread(), run as RunRow, other);
    await resolveForStart(tx, agents, thread(), run as RunRow);
    expect(inside).toHaveBeenCalledTimes(3);
    expect(seen).toEqual([[FACT], [FACT], [FACT]]);
  });
});
