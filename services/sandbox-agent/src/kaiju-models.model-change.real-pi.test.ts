import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalGateway, type LocalGateway } from "@kaiju/model-gateway/testing";
import type { SandboxToServerFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelWiring } from "./models/types.js";
import { RUN, RUN_2, THREAD, runStart, startHarness, type Harness } from "./testing/harness.js";
import { PI_AVAILABLE, PI_BIN, REAL_POLICY_EXTENSION } from "./testing/real-pi.js";

/**
 * KOBE-279 with the REAL Pi 1.0.0 and kaiju-models: a run whose model differs from the one its
 * branch is on leaves a `model_change` entry right before its prompt (after the agent's
 * `kaiju.branch` marker when it branches), so the chat shows "Model changed to …" there (KOBE-209,
 * KOBE-217); a run on the branch's own model leaves none.
 */
const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODELS_EXTENSION =
  process.env.CI === undefined
    ? path.join(PACKAGE, "src/kaiju-models/index.ts")
    : path.join(PACKAGE, "dist/kaiju-models/index.js");
if (process.env.CI !== undefined && !existsSync(MODELS_EXTENSION)) {
  throw new Error(`kaiju-models is not built: ${MODELS_EXTENSION} (run pnpm build first)`);
}

const RUN_3 = "4f5a6b7c-8d9e-4fa0-9b2c-3d4e5f607183";
const RUN_4 = "5a6b7c8d-9eaf-4b01-8c3d-4e5f60718294";
const OPENAI = { alias: "fast", gateway_model: "openai/gpt-fake", api: "openai-completions" };
const ANTHROPIC = {
  alias: "smart",
  gateway_model: "anthropic/claude-fake",
  api: "anthropic-messages",
};

interface Entry {
  readonly type: string;
  readonly id: string;
  readonly parentId: string | null;
  readonly modelId?: string;
  readonly customType?: string;
  readonly message?: { readonly role: string; readonly content: unknown; readonly model?: string };
}

let h: Harness | undefined;
let gateway: LocalGateway | undefined;
afterEach(async () => {
  expect(h?.server.violations ?? []).toEqual([]);
  await h?.close();
  await gateway?.close();
  h = gateway = undefined;
});

async function start(): Promise<Harness> {
  gateway = await startLocalGateway({
    enabledModels: [OPENAI.gateway_model, ANTHROPIC.gateway_model],
    isRunLeased: () => true,
  });
  const session = gateway.mintToken();
  const models: ModelWiring = {
    gatewayUrl: gateway.url,
    extension: MODELS_EXTENSION,
    tokens: { current: async () => session, onChange: () => () => undefined },
  };
  h = await startHarness({
    piBin: PI_BIN,
    env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
    models,
  });
  return h;
}

interface ModelLimits {
  readonly max_output_tokens: number;
  readonly context_window: number;
}

async function run(
  harness: Harness,
  runId: string,
  message: string,
  model: typeof OPENAI,
  parentEntryId?: string,
  modelLimits?: ModelLimits,
): Promise<void> {
  const extra = {
    run_id: runId,
    config: modelLimits === undefined ? { model } : { model, model_limits: modelLimits },
    ...(parentEntryId === undefined ? {} : { parent_entry_id: parentEntryId }),
  };
  const result = await harness.server.command(runStart(message, extra), 60_000);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  await harness.server.waitFor(
    (f: SandboxToServerFrame) =>
      f.type === "pi.event" && f.run_id === runId && f.event.type === "agent_settled",
    60_000,
  );
}

async function entries(harness: Harness): Promise<Entry[]> {
  const text = await readFile(path.join(harness.sessions, `${THREAD}.jsonl`), "utf8");
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Entry)
    .filter((e) => e.type !== "session");
}

/** The path from the root to `leafId`, each entry as a short label. */
function branch(all: readonly Entry[], leafId: string): string[] {
  const byId = new Map(all.map((e) => [e.id, e]));
  const path: string[] = [];
  for (
    let e = byId.get(leafId);
    e !== undefined;
    e = e.parentId ? byId.get(e.parentId) : undefined
  ) {
    path.unshift(label(e));
  }
  return path;
}

function label(e: Entry): string {
  if (e.type === "model_change") return `model_change ${e.modelId}`;
  if (e.type === "custom") return `custom ${e.customType}`;
  if (e.type !== "message" || !e.message) return e.type;
  const { role, content, model } = e.message;
  if (role === "user") {
    const text = typeof content === "string" ? content : JSON.stringify(content);
    return `user ${text.replace(/^.*"text":"([^"]*)".*$/, "$1")}`;
  }
  return `${role} ${model ?? ""}`.trim();
}

const userEntry = (all: readonly Entry[], text: string) =>
  all.filter((e) => e.type === "message" && label(e) === `user ${text}`);
const lastAssistant = (all: readonly Entry[]) =>
  all.filter((e) => e.type === "message" && e.message?.role === "assistant").at(-1) as Entry;

/** The branch after the session's setup entries (thinking level, first model, system). */
const afterSetup = (path: readonly string[]) => path.slice(path.indexOf("user one"));

describe.skipIf(!PI_AVAILABLE)("model_change entries in real Pi (KOBE-279)", () => {
  it("a run on another model records the switch before its prompt; the same model records none (ac-1)", async () => {
    const harness = await start();
    await run(harness, RUN, "one", OPENAI);
    await run(harness, RUN_2, "two", ANTHROPIC);
    await run(harness, RUN_3, "three", ANTHROPIC);
    const all = await entries(harness);
    expect(afterSetup(branch(all, lastAssistant(all).id))).toEqual([
      "user one",
      "assistant openai/gpt-fake",
      "model_change anthropic/claude-fake",
      // Pi 1.9.1+ names the model in the system prompt: a switch also patches that section.
      "system",
      "user two",
      "assistant anthropic/claude-fake",
      "user three",
      "assistant anthropic/claude-fake",
    ]);
    // The patch carries only the model section, in the exact form the server accepts
    // (`isRunModelPatch` in services/server/src/runs/run-prompt-pi.ts, KOBE-1046).
    const patch = all.find(
      (e) =>
        e.parentId ===
        all.find((m) => m.type === "model_change" && m.modelId === ANTHROPIC.gateway_model)?.id,
    );
    expect(patch?.message).toEqual({
      role: "system",
      content: "",
      sections: {
        model:
          "<model>\nYou are powered by the model anthropic/claude-fake (provider: kaiju).\n</model>",
      },
      timestamp: expect.any(Number),
    });
  }, 180_000);

  it("a branch on another model records the switch on the new branch, after its marker (ac-2)", async () => {
    const harness = await start();
    await run(harness, RUN, "one", OPENAI);
    await run(harness, RUN_2, "two", OPENAI);
    const before = await entries(harness);
    const firstAnswer = before.find((e) => label(e) === "assistant openai/gpt-fake") as Entry;
    const oldBranch = branch(before, lastAssistant(before).id);

    // Regenerate "two" with Anthropic: Pi restarts on the branch point (the agent's marker).
    await run(harness, RUN_3, "two", ANTHROPIC, firstAnswer.id);
    let all = await entries(harness);
    expect(afterSetup(branch(all, lastAssistant(all).id))).toEqual([
      "user one",
      "assistant openai/gpt-fake",
      "custom kaiju.branch",
      "model_change anthropic/claude-fake",
      // Pi 1.9.1+ names the model in the system prompt: a switch also patches that section.
      "system",
      "user two",
      "assistant anthropic/claude-fake",
    ]);
    // The old branch is untouched.
    expect(branch(all, lastAssistantOf(all, "two", 0))).toEqual(oldBranch);

    // Again from the same point on the branch's own model (OpenAI, as "one" answered): no entry.
    await run(harness, RUN_4, "two", OPENAI, firstAnswer.id);
    all = await entries(harness);
    expect(afterSetup(branch(all, lastAssistant(all).id))).toEqual([
      "user one",
      "assistant openai/gpt-fake",
      "custom kaiju.branch",
      "user two",
      "assistant openai/gpt-fake",
    ]);
    expect(userEntry(all, "two")).toHaveLength(3);
  }, 240_000);

  // KOBE-280: the web's marker fixtures (apps/web/lib/chat/testing/pi-sequences.ts) copy these.
  it("regenerating the first answer on another model branches below the session's setup entries", async () => {
    const harness = await start();
    await run(harness, RUN, "one", OPENAI);
    const before = await entries(harness);
    const prompt = userEntry(before, "one")[0] as Entry;
    const oldBranch = branch(before, lastAssistant(before).id);
    expect(oldBranch).toEqual([
      "model_change openai/gpt-fake",
      "thinking_level_change",
      "system",
      "user one",
      "assistant openai/gpt-fake",
    ]);

    // Regenerate with…: the branch point is the prompt's parent, Pi's last setup entry.
    await run(harness, RUN_2, "one", ANTHROPIC, prompt.parentId as string);
    const all = await entries(harness);
    // One model_change on the new branch; the root one (Pi's setup) is shared by both versions.
    expect(branch(all, lastAssistant(all).id)).toEqual([
      "model_change openai/gpt-fake",
      "thinking_level_change",
      "system",
      "custom kaiju.branch",
      "model_change anthropic/claude-fake",
      // Pi 1.9.1+ names the model in the system prompt: a switch also patches that section.
      "system",
      "user one",
      "assistant anthropic/claude-fake",
    ]);
    expect(branch(all, lastAssistantOf(all, "one", 0))).toEqual(oldBranch);
  }, 180_000);

  // KOBE-827 ac-2: a session written before the rename records Pi's provider as `kobe` and the
  // agent's branch markers as `kobe.branch`. On a new image (provider `kaiju`) it resumes: the
  // next run answers on the same branch and records no model switch (without kaiju-models'
  // read of the old provider id, Pi would record a same-model `model_change` here).
  it("resumes a session from before the rename (provider kobe, kobe.branch) without a switch", async () => {
    const first = await start();
    await run(first, RUN, "one", OPENAI);
    const before = await entries(first);
    await run(first, RUN_2, "two", OPENAI, lastAssistant(before).id);
    const file = path.join(first.sessions, `${THREAD}.jsonl`);
    const written = await readFile(file, "utf8");
    expect(written).toContain('"provider":"kaiju"');
    expect(written).toContain('"customType":"kaiju.branch"');
    const old = written
      .replaceAll('"provider":"kaiju"', '"provider":"kobe"')
      .replaceAll('"customType":"kaiju.branch"', '"customType":"kobe.branch"');
    const firstWorkspace = first.workspace;
    await first.close();
    await gateway?.close();
    h = gateway = undefined;

    // The volume wakes on the new image: same session file, a new agent and Pi.
    const second = await start();
    await mkdir(second.sessions, { recursive: true });
    // Pi's header records the workspace it ran in: the same /workspace in a pod.
    const moved = old.replaceAll(firstWorkspace, second.workspace);
    await writeFile(path.join(second.sessions, `${THREAD}.jsonl`), moved, { mode: 0o600 });
    await run(second, RUN_3, "three", OPENAI);
    const all = await entries(second);
    expect(afterSetup(branch(all, lastAssistant(all).id))).toEqual([
      "user one",
      "assistant openai/gpt-fake",
      "custom kobe.branch",
      "user two",
      "assistant openai/gpt-fake",
      "user three",
      "assistant openai/gpt-fake",
    ]);
  }, 240_000);

  // KOBE-1046: a session written by Pi 1.6 has no `model` section in its system entry. On the
  // 1.10 image the next run patches that section in (no model change: the same model), right
  // before its prompt, in the form the server accepts there (`isRunModelPatch`).
  it("resumes a session written before Pi 1.9.1 with one model patch before the next prompt", async () => {
    const first = await start();
    await run(first, RUN, "one", OPENAI);
    const file = path.join(first.sessions, `${THREAD}.jsonl`);
    const lines = (await readFile(file, "utf8")).split("\n").filter((l) => l.trim() !== "");
    const older = lines.map((line) => {
      const e = JSON.parse(line) as {
        message?: { role?: string; sections?: Record<string, unknown> };
      };
      if (e.message?.role !== "system" || e.message.sections === undefined) return line;
      const { model: _model, ...sections } = e.message.sections;
      return JSON.stringify({ ...e, message: { ...e.message, sections } });
    });
    expect(older.join("\n")).not.toContain("<model>");
    const firstWorkspace = first.workspace;
    await first.close();
    await gateway?.close();
    h = gateway = undefined;

    const second = await start();
    await mkdir(second.sessions, { recursive: true });
    const moved = `${older.join("\n")}\n`.replaceAll(firstWorkspace, second.workspace);
    await writeFile(path.join(second.sessions, `${THREAD}.jsonl`), moved, { mode: 0o600 });
    const before = await entries(second);
    await run(second, RUN_2, "two", OPENAI, lastAssistant(before).id);
    const all = await entries(second);
    expect(afterSetup(branch(all, lastAssistant(all).id))).toEqual([
      "user one",
      "assistant openai/gpt-fake",
      "custom kaiju.branch",
      "system",
      "user two",
      "assistant openai/gpt-fake",
    ]);
    const patch = all.find(
      (e) => e.parentId === all.find((m) => m.customType === "kaiju.branch")?.id,
    );
    expect(patch?.message).toEqual({
      role: "system",
      content: "",
      sections: {
        model: "<model>\nYou are powered by the model openai/gpt-fake (provider: kaiju).\n</model>",
      },
      timestamp: expect.any(Number),
    });
  }, 240_000);

  it("a limits re-select on the same model records a same-model model_change (KOBE-259)", async () => {
    const harness = await start();
    await run(harness, RUN, "one", OPENAI, undefined, {
      max_output_tokens: 1_000,
      context_window: 100_000,
    });
    await run(harness, RUN_2, "two", OPENAI, undefined, {
      max_output_tokens: 2_000,
      context_window: 100_000,
    });
    const all = await entries(harness);
    expect(afterSetup(branch(all, lastAssistant(all).id))).toEqual([
      "user one",
      "assistant openai/gpt-fake",
      "model_change openai/gpt-fake",
      "user two",
      "assistant openai/gpt-fake",
    ]);
  }, 180_000);
});

/** The assistant entry answering the `n`th prompt with `text`. */
function lastAssistantOf(all: readonly Entry[], text: string, n: number): string {
  const prompt = userEntry(all, text)[n] as Entry;
  return (all.find((e) => e.parentId === prompt.id) as Entry).id;
}
