import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHttpBifrostAdmin } from "./bifrost-admin.js";
import { buildDesiredState, virtualKeyName, type ProviderInput } from "./desired.js";
import { reconcile } from "./reconcile.js";

/**
 * KOBE-1068: Bifrost's automatic prompt caching (`prompt_cache.auto_inject`) against the real
 * binary, with a fake Anthropic upstream that records each request body. Opt-in:
 * KAIJU_TEST_BIFROST_BIN=<path to bifrost-http> (CI has no binary).
 *
 * The Pi-shaped requests follow Pi 1.10's Anthropic provider (`pi-ai` `anthropic-messages.js`):
 * `cache_control` on the system prompt, the last tool and the last user message.
 */
const BIN = process.env.KAIJU_TEST_BIFROST_BIN;
const PASSWORD = "integration-admin-password-0001";
const logger = pino({ level: "silent" });
const MODEL = "claude-sonnet-4-5";

function recordingAnthropic(bodies: string[]): Server {
  return createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      if ((req.url ?? "").endsWith("/v1/messages")) bodies.push(body);
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          id: "m1",
          type: "message",
          role: "assistant",
          model: MODEL,
          content: [{ type: "text", text: "pong" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    });
  });
}

const ephemeral = { type: "ephemeral" };
const SYSTEM = "You are a careful assistant. ".repeat(4);
const TOOL = { name: "read", description: "Read a file", input_schema: { type: "object" } };

/** Pi's request: three markers (system, last tool, last user message). */
const piRequest = {
  model: `anthropic/${MODEL}`,
  max_tokens: 8,
  system: [{ type: "text", text: SYSTEM, cache_control: ephemeral }],
  tools: [{ ...TOOL, cache_control: ephemeral }],
  messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: ephemeral }] }],
};
/** Pi when the last message carries no marker (it marks only a user message's last text block). */
const piSystemAndToolOnly = {
  ...piRequest,
  messages: [
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "text", text: "hello" }] },
    { role: "user", content: [{ type: "image", source: { type: "url", url: "https://x/y.png" } }] },
  ],
};
const unmarkedMessages = {
  model: `anthropic/${MODEL}`,
  max_tokens: 8,
  system: SYSTEM,
  messages: [{ role: "user", content: "hi" }],
};
const unmarkedChat = {
  model: `anthropic/${MODEL}`,
  max_tokens: 8,
  messages: [
    { role: "system", content: SYSTEM },
    { role: "user", content: "hi" },
  ],
};

/** Every `cache_control` in a request body, as `<where>` labels. */
function markers(body: string): string[] {
  const j = JSON.parse(body) as {
    system?: { cache_control?: unknown }[];
    tools?: { cache_control?: unknown }[];
    messages?: { content?: unknown }[];
  };
  const out: string[] = [];
  for (const b of Array.isArray(j.system) ? j.system : []) if (b.cache_control) out.push("system");
  for (const t of j.tools ?? []) if (t.cache_control) out.push("tool");
  (j.messages ?? []).forEach((m, i) => {
    const blocks = Array.isArray(m.content) ? (m.content as { cache_control?: unknown }[]) : [];
    for (const b of blocks) if (b.cache_control) out.push(`message ${i}`);
  });
  return out;
}

describe.skipIf(!BIN)("Bifrost automatic prompt caching (real binary)", () => {
  let dir = "";
  let bifrost: ChildProcess | undefined;
  let upstream: Server;
  const bodies: string[] = [];
  let base = "";
  let up = "";

  beforeAll(async () => {
    upstream = recordingAnthropic(bodies);
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    dir = mkdtempSync(join(tmpdir(), "kaiju-bifrost-cache-"));
    const port = 19000 + Math.floor(Math.random() * 1000);
    base = `http://127.0.0.1:${port}`;
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        encryption_key: "env.BIFROST_ENCRYPTION_KEY",
        client: {
          enforce_auth_on_inference: true,
          enable_logging: false,
          disable_content_logging: true,
          allow_direct_keys: false,
        },
        governance: {
          auth_config: {
            admin_username: "env.BIFROST_ADMIN_USERNAME",
            admin_password: "env.BIFROST_ADMIN_PASSWORD",
            is_enabled: true,
          },
        },
        config_store: { enabled: true, type: "sqlite", config: { path: join(dir, "config.db") } },
        logs_store: { enabled: false },
      }),
    );
    bifrost = spawn(BIN ?? "", ["-app-dir", dir, "-port", String(port), "-host", "127.0.0.1"], {
      env: {
        ...process.env,
        BIFROST_ENCRYPTION_KEY: "integration-encryption-key-0001",
        BIFROST_ADMIN_USERNAME: "kaiju",
        BIFROST_ADMIN_PASSWORD: PASSWORD,
      },
      stdio: "ignore",
    });
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const ok = await fetch(`${base}/health`).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error("bifrost did not start");
  }, 90_000);

  afterAll(async () => {
    bifrost?.kill("SIGTERM");
    await new Promise<void>((r) => upstream.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  });

  it("adds one marker only to requests without any, leaves Pi's markers alone, off clears it", async () => {
    const admin = createHttpBifrostAdmin({ baseUrl: base, username: "kaiju", password: PASSWORD });
    const teamId = randomUUID();
    const userId = randomUUID();
    const provider = (promptCacheAutoInject: boolean): ProviderInput[] => [
      {
        id: "anthropic",
        kind: "anthropic",
        baseUrl: up,
        allowPrivateNetwork: true,
        apiKey: "up-anthropic",
        promptCacheAutoInject,
      },
    ];
    const state = (on: boolean) =>
      buildDesiredState(
        {
          providers: provider(on),
          catalog: [{ alias: "smart", providerId: "anthropic", model: MODEL }],
          teams: [{ teamId, members: [userId], aliases: ["smart"] }],
        },
        "f".repeat(40),
      );
    const first = await reconcile(state(true), admin, logger);
    expect(first.errors).toEqual([]);
    expect((await reconcile(state(true), admin, logger)).changes).toBe(0);
    const vk = first.virtualKeys.get(virtualKeyName(teamId, userId))?.value ?? "";

    /** Sends one request through the member's key; returns where the upstream saw markers. */
    const send = async (path: string, body: unknown) => {
      const before = bodies.length;
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-bf-vk": vk,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(body),
      });
      expect(res.status, path).toBe(200);
      await res.text();
      expect(bodies.length).toBe(before + 1);
      return markers(bodies[bodies.length - 1] ?? "{}");
    };
    const messages = (b: unknown) => send("/anthropic/v1/messages", b);
    const chat = (b: unknown) => send("/v1/chat/completions", b);

    // On: Pi's own markers reach Anthropic unchanged (no fourth, none moved).
    expect(await messages(piRequest)).toEqual(["system", "tool", "message 0"]);
    // A system or tool marker counts as the caller's: nothing is added to the messages.
    expect(await messages(piSystemAndToolOnly)).toEqual(["system", "tool"]);
    // A request without markers gets exactly one, on its first block (the system prompt).
    expect(await messages(unmarkedMessages)).toEqual(["system"]);
    expect(await chat(unmarkedChat)).toEqual(["system"]);

    // Off: the provider's block is cleared (an omitted block would keep it on), nothing is added.
    expect((await reconcile(state(false), admin, logger)).errors).toEqual([]);
    expect((await admin.listProviders()).find((p) => p.name === "anthropic")).toMatchObject({
      promptCacheAutoInject: false,
    });
    expect(await messages(unmarkedMessages)).toEqual([]);
    expect(await chat(unmarkedChat)).toEqual([]);
    expect(await messages(piRequest)).toEqual(["system", "tool", "message 0"]);
  }, 60_000);
});
