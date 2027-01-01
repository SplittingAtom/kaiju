import { helloFrameSchema } from "@kaiju/protocol/sandbox-wire";
import { describe, expect, it } from "vitest";
import { ASK_USER_ON, helloCapabilities } from "./capabilities.js";
import type { AgentDeps, WorkspaceHooks } from "./deps.js";

/**
 * KOBE-1171: the server parses `hello` with the protocol's schema and drops a frame that fails it,
 * so an agent announcing more capabilities than `hello.capabilities` allows never connects (every
 * run then times out at "Your workspace did not answer in time"). A fully wired agent, every
 * optional dependency present and every switch on, must still send a valid `hello`.
 */
const workspace: WorkspaceHooks = {
  beforeRun: () => Promise.resolve(),
  runEnded: () => undefined,
  pushPath: () => Promise.reject(new Error("unused")),
  pushAll: () => Promise.resolve(),
  pullNow: () => Promise.resolve(),
  flush: () => Promise.resolve(),
  prove: () => Promise.resolve(),
  movedOnServer: () => undefined,
  syncNow: () => Promise.resolve(true),
  onConflict: () => undefined,
};

const FULL = {
  toolsExtension: "/opt/kaiju/pi-extensions/kaiju-tools/index.js",
  workspace,
  skills: {},
  skillEval: {},
  kernels: {},
  mcp: {},
  models: {},
  askUser: true,
  codemodeExtension: "/opt/kaiju/pi-extensions/kaiju-codemode/index.js",
} as unknown as AgentDeps;

function hello(deps: AgentDeps): unknown {
  return {
    v: 1,
    type: "hello",
    sandbox_id: "6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f",
    agent_version: "1.0.0",
    pi_version: "1.12.0",
    runs: [],
    capabilities: helloCapabilities(deps),
  };
}

describe("hello capabilities (KOBE-1171)", () => {
  it("a fully wired agent's hello passes the protocol schema, ask_user included", () => {
    const caps = helloCapabilities(FULL);
    expect(caps).toContain("ask_user");
    expect(caps).toContain("skill_eval");
    expect(caps).toContain("codemode");
    expect(caps).toContain("shared_file_tools");
    expect(new Set(caps).size).toBe(caps.length);
    const parsed = helloFrameSchema.safeParse(hello(FULL));
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it("so does the agent index.ts wires (skillEval always set) with the default ASK_USER_ON", () => {
    const { askUser: _askUser, ...deps } = FULL;
    const caps = helloCapabilities(deps as AgentDeps);
    expect(caps.includes("ask_user")).toBe(ASK_USER_ON);
    const parsed = helloFrameSchema.safeParse(hello(deps as AgentDeps));
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it("announces codemode only with the kaiju-codemode extension (KOBE-1076)", () => {
    const { codemodeExtension: _codemode, ...deps } = FULL;
    expect(helloCapabilities(deps as AgentDeps)).not.toContain("codemode");
  });
});
