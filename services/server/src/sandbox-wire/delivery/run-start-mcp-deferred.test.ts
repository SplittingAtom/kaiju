import { randomUUID } from "node:crypto";
import {
  CAPABILITY_MCP,
  CAPABILITY_MCP_DEFERRED,
  type RunStartFrame,
  type ServerToSandboxFrame,
} from "@kaiju/protocol/sandbox-wire";
import { describe, expect, it } from "vitest";
import type { CommandRow } from "../commands.js";
import type { DeliveryEnv } from "./env.js";
import { prepareRunStart } from "./run-start.js";

/**
 * KOBE-1067 at delivery: a server's `tool_exposure` reaches only agents that announced
 * `mcp_deferred`. An older agent's strict schema would refuse the field (and the run), so it gets
 * the same connectors without it: every tool `direct`, as before.
 */
const THREAD = randomUUID();
const RUN = randomUUID();
const ID = randomUUID();

function env(capabilities: readonly string[]): DeliveryEnv {
  return {
    ctx: { db: {} },
    host: {
      target: { teamId: randomUUID(), userId: randomUUID(), evalThreadId: THREAD },
      hasCapability: (name: string) => capabilities.includes(name),
      log: { warn: () => undefined },
    },
  } as unknown as DeliveryEnv;
}

const tools = [{ name: "search", pi_name: "mcp__big__search" }];
const mcp = {
  servers: [
    { name: "big", connector_id: ID, tools, tool_exposure: "deferred" },
    { name: "small", connector_id: ID, tools: [{ name: "a", pi_name: "mcp__small__a" }] },
  ],
};
const row = { id: randomUUID(), kind: "run.start", threadId: THREAD, runId: RUN } as CommandRow;
const start = {
  v: 1,
  type: "run.start",
  command_id: "c1",
  run_id: RUN,
  thread_id: THREAD,
  message: "hi",
  mcp,
} as unknown as ServerToSandboxFrame;
const hooks = {
  recordMemory: () => undefined,
  conflictsCarried: () => undefined,
  draftChangesCarried: () => undefined,
};
const prepare = (e: DeliveryEnv) =>
  prepareRunStart(e, row, start as RunStartFrame, start, hooks) as Promise<RunStartFrame>;

describe("run.start.mcp tool_exposure delivery (KOBE-1067)", () => {
  it("keeps tool_exposure for an agent announcing mcp_deferred", async () => {
    const out = await prepare(env([CAPABILITY_MCP, CAPABILITY_MCP_DEFERRED]));
    expect(out.mcp).toEqual(mcp);
  });

  it("drops it, keeping the connectors, for an older agent", async () => {
    const out = await prepare(env([CAPABILITY_MCP]));
    expect(out.mcp?.servers.map((s) => s.name)).toEqual(["big", "small"]);
    expect(out.mcp?.servers.some((s) => "tool_exposure" in s)).toBe(false);
    expect(out.mcp?.servers[0]?.tools).toEqual(tools);
  });

  it("sends no mcp at all to an agent without mcp", async () => {
    expect(await prepare(env([CAPABILITY_MCP_DEFERRED]))).not.toHaveProperty("mcp");
  });
});
