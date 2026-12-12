import { describe, expect, it, vi } from "vitest";
import { createChatApi } from "./api";
import { ChatSession } from "./session";
import { FakeKaiju } from "./testing/fake-kaiju";

/** KOBE-1002 review: a failed settings read is not kept for a minute; a good one is. */
describe("ChatSession.contextStarterMember", () => {
  const reads = (fake: FakeKaiju) =>
    fake.requests.filter((r) => r.path === "/v1/team/context-starters/hide").length;

  it("asks again after a failed read, and reuses a good one", async () => {
    const fake = new FakeKaiju();
    fake.contextStarterMember = { hidden: false, active: true };
    const ok = fake.fetch;
    let fail = true;
    const fetchFn = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      fail ? Promise.resolve(new Response("{}", { status: 503 })) : ok(input, init),
    ) as unknown as typeof fetch;
    const session = new ChatSession({
      teamId: fake.teamId,
      api: createChatApi(fake.teamId, fetchFn),
    });
    expect(await session.contextStarterMember()).toBeNull();
    fail = false;
    expect(await session.contextStarterMember()).toEqual({ hidden: false, active: true });
    expect(await session.contextStarterMember()).toEqual({ hidden: false, active: true });
    expect(reads(fake)).toBe(1);
  });
});
