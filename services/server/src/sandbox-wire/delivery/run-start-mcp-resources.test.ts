import { randomUUID } from "node:crypto";
import {
  CAPABILITY_MCP,
  CAPABILITY_MCP_DEFERRED,
  CAPABILITY_MCP_RESOURCES,
  type RunStartFrame,
  type ServerToSandboxFrame,
} from "@kaiju/protocol/sandbox-wire";
import { describe, expect, it } from "vitest";
import type { CommandRow } from "../commands.js";
import type { DeliveryEnv } from "./env.js";
import { prepareRunStart } from "./run-start.js";

/**
 * KOBE-1121 at delivery: the resource flags reach only agents that announced `mcp_resources`. An
 * older agent's strict schema would refuse them (and the run), so it gets the connectors without
 * them, and none listed only for their resources.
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

const tools = [{ name: "search", pi_name: "mcp__docs__search" }];
const mcp = {
  servers: [
    { name: "docs", connector_id: ID, tools, resources: true, resource_templates: true },
    { name: "files", connector_id: ID, tools: [], resources: true },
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

describe("run.start.mcp resources delivery (KOBE-1121)", () => {
  it("keeps the flags for an agent announcing mcp_resources", async () => {
    const out = await prepare(
      env([CAPABILITY_MCP, CAPABILITY_MCP_DEFERRED, CAPABILITY_MCP_RESOURCES]),
    );
    expect(out.mcp).toEqual(mcp);
  });

  it("drops them, and resource-only connectors, for an older agent", async () => {
    const out = await prepare(env([CAPABILITY_MCP, CAPABILITY_MCP_DEFERRED]));
    expect(out.mcp?.servers).toEqual([{ name: "docs", connector_id: ID, tools }]);
  });
});
