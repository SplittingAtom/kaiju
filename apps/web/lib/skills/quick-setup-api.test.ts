import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyQuickSetup,
  getQuickSetupColumns,
  getQuickSetupStatus,
  isSetupModeOff,
  previewQuickSetup,
} from "./quick-setup-api";

const calls: { url: string; init: RequestInit }[] = [];
function stub(status: number, body: unknown) {
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }),
  );
}
afterEach(() => vi.unstubAllGlobals());

describe("quick-setup api", () => {
  it("reads the status and the columns (with the team id when given)", async () => {
    stub(200, { on: true, until: "2026-12-19T00:00:00Z" });
    const res = await getQuickSetupStatus();
    expect(res.ok && res.data.on).toBe(true);
    expect(calls[0]?.url).toBe("/v1/site/skills/quick-setup/status");
    stub(200, { catalog: [], team: [], mine: [] });
    await getQuickSetupColumns("t 1");
    expect(calls[0]?.url).toBe("/v1/site/skills/quick-setup/columns?teamId=t%201");
    await getQuickSetupColumns();
    expect(calls.at(-1)?.url).toBe("/v1/site/skills/quick-setup/columns");
  });

  it("posts the staged changes to preview and apply", async () => {
    const body = {
      teamId: "t-1",
      changes: [
        { id: "c1", op: "remove" as const, ref: { kind: "personal" as const, skillId: "s" } },
      ],
    };
    stub(200, { changes: [] });
    await previewQuickSetup(body);
    expect(calls[0]?.url).toBe("/v1/site/skills/quick-setup/preview");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(body);
    stub(200, { results: [] });
    await applyQuickSetup(body);
    expect(calls[0]?.url).toBe("/v1/site/skills/quick-setup/apply");
  });

  it("recognises setup_mode_off", async () => {
    stub(409, { code: "setup_mode_off", message: "off" });
    const res = await applyQuickSetup({ changes: [] });
    expect(!res.ok && isSetupModeOff(res.error)).toBe(true);
  });
});
