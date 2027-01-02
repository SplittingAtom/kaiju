import { describe, expect, it } from "vitest";
import type { PolicyDecision, PolicyInput } from "@kaiju/protocol";
import { KAIJU_BUILTIN_CONNECTOR_ID } from "@kaiju/db";
import { batchable } from "../approvals/approve-all.js";
import {
  ADMIN_CHANGES,
  allowedDelegatedWrite,
  DECIDES_ACCESS,
  DELEGATED_WRITES_ALLOWED,
  PREVIEWS,
} from "../authz/delegated-writes.js";
import { describePinnedTool } from "../mcp/catalog.js";
import { guardKaijuAdmin, isKaijuAdminAsk } from "../policy/kaiju-admin-guard.js";
import { KAIJU_SITE_SAMPLES } from "../testing/kaiju-site-samples.js";
import { KAIJU_TEAM_SAMPLES } from "../testing/kaiju-team-samples.js";
import { kaijuPinnedTool } from "./pinned.js";
import { KAIJU_ADMIN_TOOLS, kaijuToolByName } from "./tools/index.js";

/**
 * KOBE-1214 (Shared Folders SE4): the writes a delegated session may make are exactly the routes of
 * the Kaiju connector's tools, each asked as its guard has it.
 */
const SAMPLES: Readonly<Record<string, unknown>> = { ...KAIJU_TEAM_SAMPLES, ...KAIJU_SITE_SAMPLES };
const ID = "00000000-0000-4000-8000-000000000001";
/** A second input where a tool has a second route: no budget of their own any more. */
const SECOND: Readonly<Record<string, unknown>> = {
  team_budgets_set_member: {
    user_id: ID,
    from: { monthly_usd: 10, daily_usd: null, monthly_tokens: null, daily_tokens: null },
    to: null,
  },
};
const writes = KAIJU_ADMIN_TOOLS.flatMap((tool) =>
  [SAMPLES[tool.name], SECOND[tool.name]]
    .filter((input) => input !== undefined)
    .map((input) => ({ tool, route: tool.route(tool.input.parse(input)) }))
    .filter(({ route }) => route.method !== "GET"),
);
const nameOf = (a: { method: string; path: string }) => `${a.method} ${a.path}`;

describe("the writes an agent may make for its member", () => {
  it.each(writes.map((w) => [`${w.tool.name}: ${w.route.method}`, w] as const))(
    "%s is on the list, under the tool's name",
    (_name, { tool, route }) => {
      expect(allowedDelegatedWrite(route.method, `/v1${route.path}`)?.tools).toContain(tool.name);
    },
  );

  it("are each a route its tools call, and listed once", () => {
    const called = new Set(
      writes.map(({ tool, route }) => {
        const entry = allowedDelegatedWrite(route.method, `/v1${route.path}`);
        return entry === undefined ? "" : `${nameOf(entry)} ${tool.name}`;
      }),
    );
    const listed = DELEGATED_WRITES_ALLOWED.flatMap((a) => a.tools.map((t) => `${nameOf(a)} ${t}`));
    expect(listed.filter((entry) => !called.has(entry))).toEqual([]);
    expect(new Set(DELEGATED_WRITES_ALLOWED.map(nameOf)).size).toBe(
      DELEGATED_WRITES_ALLOWED.length,
    );
  });

  it("hold nothing a member or an admin decides in the browser only", () => {
    const never =
      /^\/(approvals|me|runs|threads|projects|workspace|uploads|files|artifacts|agent-questions|elicitations|egress|connector-grants|site-credentials)(\/|$)|policy|break-glass|legal-hold|app-grants|ownership|deletion|headers|site-key/;
    expect(DELEGATED_WRITES_ALLOWED.map((a) => a.path).filter((p) => never.test(p))).toEqual([]);
  });

  it("name what decides access as a group of its own", () => {
    const access = DELEGATED_WRITES_ALLOWED.filter((a) => /egress|grants/.test(a.path));
    expect(access).toEqual(DECIDES_ACCESS);
  });
});

const policyInput = (mode: string, kind = "user") =>
  ({
    actor: { user_id: "u", kind },
    run: { run_id: "r", thread_id: "t", approval_mode: mode },
  }) as unknown as PolicyInput;
/** What lets a call through unasked: Dangerous mode, a remembered approval, a rule of the Workspace. */
const ALLOWS = ["dangerous_mode", "user_allow_rule", "team_allow_rule"].map(
  (code) =>
    ({
      effect: "allow",
      risk: "write",
      reasons: [{ code, stage: "approval_mode", message: code }],
    }) as PolicyDecision,
);

const changes = (entries: typeof DECIDES_ACCESS) =>
  entries.flatMap((a) => a.tools.map((t) => [`${nameOf(a)} (${t})`, t] as const));

describe.each([
  ["decides access", changes(DECIDES_ACCESS)],
  ["an admin's change", changes(ADMIN_CHANGES)],
])("%s: asks every time", (_group, entries) => {
  it.each(entries)("%s", (_name, name) => {
    const tool = kaijuToolByName(name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    const descriptor = describePinnedTool(
      KAIJU_BUILTIN_CONNECTOR_ID,
      kaijuPinnedTool("kaiju", tool),
    );
    const decided = (decision: PolicyDecision, input: PolicyInput, evalRun = false) =>
      guardKaijuAdmin(decision, { tool: descriptor, input, evalRun, now: new Date() });

    for (const decision of ALLOWS) {
      for (const mode of ["ask-on-write", "ask-all"]) {
        const asked = decided(decision, policyInput(mode));
        expect(asked.effect).toBe("require_approval");
        // `approvals/decide.ts` and `remember-options.ts` refuse to remember such an ask.
        expect(isKaijuAdminAsk(asked.reasons)).toBe(true);
        expect(
          batchable(
            {
              risk: "write",
              tool: descriptor.name,
              inputCanonical: "{}",
              reasons: [...asked.reasons],
            } as never,
            descriptor,
          ),
        ).toBe(false);
      }
      // Nobody is asked there, so it is denied.
      expect(decided(decision, policyInput("auto")).effect).toBe("deny");
      expect(decided(decision, policyInput("ask-on-write", "schedule")).effect).toBe("deny");
      expect(decided(decision, policyInput("ask-on-write"), true).effect).toBe("deny");
    }
  });
});

it("a preview's tool changes nothing", () => {
  for (const a of PREVIEWS)
    for (const t of a.tools) expect(kaijuToolByName(t)?.readOnly, t).toBe(true);
});
