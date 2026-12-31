import { readFile, readdir } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { waitFor } from "@kaiju/protocol/testing";
import { afterEach, describe, expect, it } from "vitest";
import { GUARDED_CONFIG } from "./models/agent-config.js";
import { runStart, startHarness, type Harness } from "./testing/harness.js";
import { startListener, type Listener } from "./testing/real-pi-rpc.js";
import { PI_AVAILABLE, PI_BIN, REAL_POLICY_EXTENSION } from "./testing/real-pi.js";
import { ANTHROPIC } from "./testing/redirect-plants.js";

/**
 * KOBE-1077: Pi sends no prompt-cache warming request with the `settings.json` Kaiju writes. Real
 * agent and real Pi, with a model that has everything warming needs (kaiju-models-warmable.ts);
 * the real kaiju-models lacks it, so with that one nothing would be warmed whatever the setting.
 *
 * Two agents run side by side and differ only in `cacheWarming`. The control's refreshes are the
 * clock: once it has sent several after Kaiju's Pi settled, Kaiju's Pi was due as many.
 */
const WARMABLE_MODELS = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "testing/pi-extensions/kaiju-models-warmable.ts",
);
const SETTINGS = "settings.json";
const KAIJU_SETTINGS = GUARDED_CONFIG[SETTINGS] as string;
/** The object the agent writes and checks from, writable here for the control. */
const guarded = GUARDED_CONFIG as Record<string, string>;

interface Side {
  readonly harness: Harness;
  /** `max_tokens` of each model request, in order: a refresh is the request again with 1. */
  readonly maxTokens: number[];
}

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  guarded[SETTINGS] = KAIJU_SETTINGS;
  for (const item of open.splice(0).reverse()) await item.close();
});

/** One Anthropic answer that reports a large cached prompt, so that a refresh is worth its price. */
function answer(res: ServerResponse): void {
  const usage = { input_tokens: 10, cache_read_input_tokens: 400_000, output_tokens: 1 };
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: ANTHROPIC.gateway_model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { ...usage, cache_creation_input_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
}

/** An agent whose Pi starts with `settings`, after one run on the warmable model has settled. */
async function settledRun(settings: string): Promise<Side> {
  const maxTokens: number[] = [];
  const upstream: Listener = await startListener((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { max_tokens: number };
      maxTokens.push(body.max_tokens);
      answer(res);
    });
  });
  open.push(upstream);
  guarded[SETTINGS] = settings;
  const harness = await startHarness({
    piBin: PI_BIN,
    env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
    models: {
      gatewayUrl: upstream.url,
      extension: WARMABLE_MODELS,
      tokens: {
        current: async () => "session-token-for-the-test",
        onChange: () => () => undefined,
      },
    },
  });
  open.push(harness);
  const result = await harness.server.command(
    runStart("hello", { config: { model: { alias: "m", ...ANTHROPIC } } }),
    60_000,
  );
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  await harness.server.waitFor(
    (f) => f.type === "pi.event" && f.event.type === "agent_settled",
    60_000,
  );
  // The file this Pi started with, as the agent wrote it.
  const runtime = path.join(harness.dir, "pi-runtime");
  const [pi] = await readdir(runtime);
  expect(await readFile(path.join(runtime, pi as string, "agent", SETTINGS), "utf8")).toBe(
    settings,
  );
  return { harness, maxTokens };
}

const refreshes = (side: Side): number => side.maxTokens.filter((n) => n === 1).length;

describe.skipIf(!PI_AVAILABLE)("KOBE-1077: prompt-cache warming (real Pi)", () => {
  it("is off with Kaiju's settings.json, and on when only cacheWarming is left out", async () => {
    const { cacheWarming, ...rest } = JSON.parse(KAIJU_SETTINGS) as Record<string, unknown>;
    expect(cacheWarming).toBe("off");

    const control = await settledRun(`${JSON.stringify(rest)}\n`);
    const kaiju = await settledRun(KAIJU_SETTINGS);
    const before = refreshes(control);
    await waitFor(() => refreshes(control) >= before + 4, {
      timeout: 30_000,
      description: "the control to refresh its cache four more times",
    });

    // The control's other request is its run's; Kaiju's Pi sent that one and nothing else.
    expect(control.maxTokens.filter((n) => n !== 1)).toHaveLength(1);
    expect(kaiju.maxTokens).toHaveLength(1);
    expect(kaiju.maxTokens[0]).toBeGreaterThan(1);
  }, 180_000);
});
