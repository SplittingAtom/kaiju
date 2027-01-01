import { randomUUID } from "node:crypto";
import { CAPABILITY_PROJECTS, CAPABILITY_SHARED_FILE_TOOLS } from "@kaiju/protocol";
import type { RunStartFrame, ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import { describe, expect, it } from "vitest";
import type { CommandRow } from "../commands.js";
import type { DeliveryEnv } from "./env.js";
import { prepareRunStart } from "./run-start.js";

/**
 * KOBE-1211 (ac-6): `run.start.project.saves_directly` reaches only agents with the shared file
 * tools; a sandbox from before the upgrade gets the project as it always did.
 */
const THREAD = randomUUID();
const RUN = randomUUID();
const project = { id: randomUUID(), name: "Plan", mount: "projects/plan", access: "write" };
const start = {
  v: 1,
  type: "run.start",
  command_id: "c1",
  run_id: RUN,
  thread_id: THREAD,
  message: "hi",
  project: { ...project, saves_directly: true },
} as unknown as RunStartFrame;

function prepare(capabilities: readonly string[]): Promise<ServerToSandboxFrame> {
  const env = {
    ctx: { db: {} },
    host: {
      target: { teamId: randomUUID(), userId: randomUUID() },
      hasCapability: (name: string) => capabilities.includes(name),
      log: { warn: () => undefined },
    },
  } as unknown as DeliveryEnv;
  const row = { id: randomUUID(), kind: "run.start", threadId: THREAD, runId: RUN } as CommandRow;
  return prepareRunStart(env, row, start, start, {
    recordMemory: () => undefined,
    conflictsCarried: () => undefined,
    draftChangesCarried: () => undefined,
  });
}

describe("run.start.project for a project that saves directly (KOBE-1211)", () => {
  it("says so to an agent with the shared file tools", async () => {
    const sent = await prepare([CAPABILITY_PROJECTS, CAPABILITY_SHARED_FILE_TOOLS]);
    expect(sent).toMatchObject({ project: { ...project, saves_directly: true } });
  });

  it("leaves only that out for an older agent", async () => {
    const sent = (await prepare([CAPABILITY_PROJECTS])) as RunStartFrame;
    expect(sent.project).toEqual(project);
  });
});
