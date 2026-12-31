// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { composer, openApp, streaming } from "./testing";

/**
 * KOBE-1076: a script's (codemode) calls show under the script's card, live with their approvals
 * and after a reload from Pi's record; a reader of a shared conversation sees them read-only.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CODE = 'const a = await tools.read({ path: "a.txt" });\nreturn a;';
const card = (name: string) => screen.findByRole("region", { name });
const group = () => screen.findByRole("group", { name: "Calls this script made" });
const label = (el: HTMLElement) =>
  el.querySelector("[data-kaiju-outcome-label]")?.getAttribute("data-kaiju-outcome-label");

function storedScript(calls: readonly object[], readOnly = false) {
  const t = fake.addThread("Scripts");
  const u = fake.addEntry(t, null, { role: "user", content: "Read them" });
  const a = fake.addEntry(t, u, {
    role: "assistant",
    content: [{ type: "toolCall", id: "cm1", name: "codemode", arguments: { code: CODE } }],
  });
  const r = fake.addEntry(t, a, {
    role: "toolResult",
    toolCallId: "cm1",
    toolName: "codemode",
    content: [{ type: "text", text: "Script completed" }],
    nestedCalls: { calls, complete: true },
    isError: false,
  });
  fake.addEntry(t, r, { role: "assistant", content: [{ type: "text", text: "All read." }] });
  if (readOnly)
    Object.assign(must(fake.threads.get(t)), {
      read_only: true,
      visibility: "team",
      owner_name: "Ann",
    });
  return t;
}
const read = (n: number, over: object = {}) => ({
  id: `cm1/${n}`,
  name: "read",
  status: "ok",
  arguments: { path: `f${n}.txt` },
  ...over,
});

describe("after a reload", () => {
  it("shows the script as code and its calls under it with how each ended", async () => {
    openApp(
      fake,
      storedScript([
        read(1),
        { id: "cm1/2", name: "write", status: "error", error: "policy.denied: no", arguments: {} },
        { id: "cm1/3", name: "bash", status: "unfinished", arguments: { command: "ls" } },
      ]),
    );
    const script = await card("Tool call codemode");
    const nested = within(script).getByRole("group", { name: "Calls this script made" });
    const cards = within(nested).getAllByRole("region");
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Tool call read",
      "Tool call write",
      "Tool call bash",
    ]);
    expect(cards.map(label)).toEqual(["done", "error", "unfinished"]);
    expect(cards[2]?.textContent).toContain("Did not finish");
    const user = userEvent.setup();
    await user.click(must(within(script).getAllByRole("button", { name: /codemode/ })[0]));
    expect(must(within(script).getAllByLabelText("Input")[0]).textContent).toBe(CODE);
  });

  it("a long list opens on demand", async () => {
    openApp(fake, storedScript(Array.from({ length: 8 }, (_, i) => read(i + 1))));
    const nested = await group();
    expect(within(nested).queryAllByRole("region")).toHaveLength(0);
    const user = userEvent.setup();
    await user.click(within(nested).getByRole("button", { name: "Show all 8 calls" }));
    expect(within(nested).getAllByRole("region")).toHaveLength(8);
  });

  it("a reader of a shared conversation sees the same calls", async () => {
    openApp(fake, storedScript([read(1), read(2)], true));
    expect(within(await group()).getAllByRole("region")).toHaveLength(2);
  });
});

describe("live", () => {
  const APPROVAL = "00000000-0000-4000-8000-000900000001";

  it("an approval inside a script shows in the script's card, which waits; answering allows that call", async () => {
    const t = fake.addThread("Live");
    openApp(fake, t);
    const user = userEvent.setup();
    await user.type(await composer(), "go{Enter}");
    await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
    const runId = must(fake.activeRun(t)).run_id;
    await streaming(fake, runId);
    fake.agent.toolCall(runId, "cm1", "codemode", { code: CODE }, "m1");
    const input = { path: "out.txt", content: "x" };
    fake.emit(runId, "tool.call", {
      tool_call_id: "cm1/1",
      parent_tool_call_id: "cm1",
      tool: "write",
      input,
      risk: "write",
    });
    fake.requestApproval(runId, {
      approval_id: APPROVAL,
      tool_call_id: "cm1/1",
      tool: "write",
      input,
      risk: "write",
      reasons: [{ code: "risk_write", stage: "risk_class", message: "Changes files." }],
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const script = await card("Tool call codemode");
    const nested = await within(script).findByRole("group", { name: "Calls this script made" });
    const approval = await within(nested).findByRole("group", { name: /Approval needed/ });
    expect(approval.textContent).toContain("Your decision is for this call only");
    expect(label(script)).toBe("waiting");
    // One card per call: the nested call is no step of its own.
    expect(screen.getAllByRole("region", { name: "Tool call write" })).toHaveLength(1);
    await user.click(within(approval).getByRole("button", { name: "Allow" }));
    await within(nested).findByRole("group", { name: /^Allowed:/ });
    expect(
      fake.requests.filter((r) => r.path === `/v1/approvals/${APPROVAL}`).at(-1)?.body,
    ).toEqual({ decision: "allow" });
    await waitFor(() => expect(label(script)).toBe("running"));
  });
});
