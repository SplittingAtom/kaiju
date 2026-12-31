import { randomUUID } from "node:crypto";
import type { AgentDraftChangeNote } from "@kaiju/protocol";
import {
  CAPABILITY_CODEMODE,
  type RunStartFrame,
  type ServerToSandboxFrame,
} from "@kaiju/protocol/sandbox-wire";
import { describe, expect, it } from "vitest";
import type { CommandRow } from "../commands.js";
import type { DeliveryEnv } from "./env.js";
import { prepareRunStart, withoutCodemode, withoutCodemodeField } from "./run-start.js";

/**
 * KOBE-1076 at delivery: an agent that did not announce `codemode` gets the run without it. Its
 * strict note schema would refuse the field's name, so notes lose it too.
 */
describe("codemode delivery to older agents (KOBE-1076)", () => {
  const start = (config?: object) =>
    ({ type: "run.start", message: "hi", config }) as RunStartFrame;

  it("drops only config.codemode", () => {
    expect(withoutCodemode(start({ codemode: true, hidden_tools: ["ls"] })).config).toEqual({
      hidden_tools: ["ls"],
    });
    const plain = start({ hidden_tools: ["ls"] });
    expect(withoutCodemode(plain)).toBe(plain);
    const none = start();
    expect(withoutCodemode(none)).toBe(none);
  });

  it("drops only the field's name from a draft note", () => {
    const note = { fields: ["prompt", "codemode"] } as AgentDraftChangeNote;
    expect(withoutCodemodeField(note).fields).toEqual(["prompt"]);
  });

  it("prepareRunStart sends config.codemode only to an agent that announced it", async () => {
    const prepare = async (capabilities: readonly string[]) => {
      const threadId = randomUUID();
      const env = {
        ctx: { db: {} },
        host: {
          target: { teamId: randomUUID(), userId: randomUUID(), evalThreadId: threadId },
          hasCapability: (name: string) => capabilities.includes(name),
          log: { warn: () => undefined },
        },
      } as unknown as DeliveryEnv;
      const row = { id: randomUUID(), kind: "run.start", threadId, runId: randomUUID() };
      const frame = start({ codemode: true, hidden_tools: ["ls"] });
      const out = await prepareRunStart(
        env,
        row as CommandRow,
        frame,
        frame as ServerToSandboxFrame,
        {
          recordMemory: () => undefined,
          conflictsCarried: () => undefined,
          draftChangesCarried: () => undefined,
        },
      );
      return (out as RunStartFrame).config;
    };
    expect(await prepare([CAPABILITY_CODEMODE])).toEqual({ codemode: true, hidden_tools: ["ls"] });
    expect(await prepare([])).toEqual({ hidden_tools: ["ls"] });
  });
});
