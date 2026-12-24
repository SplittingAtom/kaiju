import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHttpBifrostAdmin } from "./bifrost-admin.js";
import { SITE_CUSTOMER, buildDesiredState, virtualKeyName, type ProviderInput } from "./desired.js";
import { reconcile } from "./reconcile.js";

/**
 * The real Bifrost (KOBE-40, D30 ac-3): the HTTP admin client and a reconcile pass against an
 * actual Bifrost binary, then inference with a member's virtual key through each provider kind
 * (OpenAI, Anthropic native, Gemini, Ollama, OpenAI-compatible) to a fake upstream. Opt-in:
 * KAIJU_TEST_BIFROST_BIN=<path to bifrost-http> (CI has no binary; e2e runs the real image).
 */
const BIN = process.env.KAIJU_TEST_BIFROST_BIN;
const PASSWORD = "integration-admin-password-0001";
const logger = pino({ level: "silent" });

/** Minimal OpenAI / Anthropic / Gemini upstream; records which credential reached it. */
function fakeUpstream(seen: string[]): Server {
  return createServer((req, res) => {
    const auth =
      req.headers.authorization ?? req.headers["x-api-key"] ?? req.headers["x-goog-api-key"];
    seen.push(`${req.method} ${req.url} ${String(auth ?? "-")}`);
    req.resume();
    req.on("end", () => {
      const path = req.url ?? "";
      let body: unknown = { object: "list", data: [] };
      if (req.method === "GET" && path === "/v1/models" && auth === undefined) {
        // Keyless OpenAI-style servers (Ollama, vLLM) list what they serve.
        body = {
          object: "list",
          data: ["llama-x", "qwen-x"].map((id) => ({ id, object: "model", owned_by: "local" })),
        };
      } else if (path.includes("/audio/transcriptions")) {
        // KOBE-1070: the OpenAI transcription answer (a duration-billed model).
        body = { text: "pong-transcribed", usage: { type: "duration", seconds: 2.5 } };
      } else if (path.includes("/chat/completions")) {
        body = {
          id: "c1",
          object: "chat.completion",
          created: 1,
          model: "m",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "pong-openai" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        };
      } else if (path.endsWith("/v1/messages")) {
        body = {
          id: "m1",
          type: "message",
          role: "assistant",
          model: "claude",
          content: [{ type: "text", text: "pong-anthropic" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      } else if (path.includes(":generateContent")) {
        body = {
          candidates: [
            { content: { role: "model", parts: [{ text: "pong-gemini" }] }, finishReason: "STOP" },
          ],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        };
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
}

describe.skipIf(!BIN)("against a real Bifrost", () => {
  let dir = "";
  let bifrost: ChildProcess | undefined;
  let upstream: Server;
  const seen: string[] = [];
  let base = "";
  let up = "";

  beforeAll(async () => {
    upstream = fakeUpstream(seen);
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    dir = mkdtempSync(join(tmpdir(), "kaiju-bifrost-"));
    const port = 18000 + Math.floor(Math.random() * 1000);
    base = `http://127.0.0.1:${port}`;
    // KOBE-1060: as the chart renders it, empty local datasheets instead of getbifrost.ai.
    writeFileSync(join(dir, "pricing.json"), "{}");
    writeFileSync(join(dir, "model-parameters.json"), "{}");
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        encryption_key: "env.BIFROST_ENCRYPTION_KEY",
        framework: {
          pricing: {
            pricing_url: `file://${join(dir, "pricing.json")}`,
            model_parameters_url: `file://${join(dir, "model-parameters.json")}`,
            mcp_library_sync_interval: 0,
          },
        },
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

  it("reconciles, then each provider kind answers through a member's virtual key", async () => {
    const admin = createHttpBifrostAdmin({ baseUrl: base, username: "kaiju", password: PASSWORD });
    const teamId = randomUUID();
    const userId = randomUUID();
    const providers: ProviderInput[] = [
      { id: "openai", kind: "openai", baseUrl: up, allowPrivateNetwork: true, apiKey: "up-openai" },
      {
        id: "anthropic",
        kind: "anthropic",
        baseUrl: up,
        allowPrivateNetwork: true,
        apiKey: "up-anthropic",
      },
      {
        id: "gemini",
        kind: "gemini",
        baseUrl: `${up}/v1beta`,
        allowPrivateNetwork: true,
        apiKey: "up-gemini",
      },
      { id: "ollama", kind: "ollama", baseUrl: up, allowPrivateNetwork: true, apiKey: undefined },
      {
        id: "vllm",
        kind: "openai_compatible",
        baseUrl: up,
        allowPrivateNetwork: true,
        apiKey: undefined,
      },
    ];
    const catalog = [
      { alias: "fast", providerId: "openai", model: "gpt-x" },
      { alias: "smart", providerId: "anthropic", model: "claude-x" },
      { alias: "gem", providerId: "gemini", model: "gemini-x" },
      { alias: "local", providerId: "ollama", model: "llama-x" },
      { alias: "qwen", providerId: "vllm", model: "qwen-x" },
    ];
    const desired = buildDesiredState(
      {
        providers,
        catalog,
        teams: [{ teamId, members: [userId], aliases: catalog.map((c) => c.alias) }],
      },
      "f".repeat(40),
    );
    const first = await reconcile(desired, admin, logger);
    expect(first.errors).toEqual([]);
    const second = await reconcile(desired, admin, logger);
    expect(second.changes).toBe(0);
    const vk = first.virtualKeys.get(virtualKeyName(teamId, userId))?.value ?? "";
    expect(vk).toMatch(/^sk-bf-/);
    // KOBE-1047: no weight on a virtual key's provider configs, so Bifrost (v2.9) never adds
    // automatic fallbacks to another provider (the shim refuses request `fallbacks` itself).
    const listed = (await fetch(`${base}/api/governance/virtual-keys`, {
      headers: { authorization: `Basic ${Buffer.from(`kaiju:${PASSWORD}`).toString("base64")}` },
    }).then((r) => r.json())) as { virtual_keys: { provider_configs: { weight?: unknown }[] }[] };
    const weights = listed.virtual_keys.flatMap((k) => k.provider_configs.map((c) => c.weight));
    expect(weights.length).toBeGreaterThan(0);
    expect(weights.every((w) => w === undefined || w === null)).toBe(true);

    const call = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, text: await r.text() }));
    const chat = (model: string, h: Record<string, string>) =>
      call("/v1/chat/completions", { model, messages: [{ role: "user", content: "ping" }] }, h);

    const vkHeader = { "x-bf-vk": vk };
    // KOBE-1060: without Bifrost's datasheets the member's model list still names the keyless
    // providers' enabled models (listed by the provider itself, not by getbifrost.ai).
    const models = (await fetch(`${base}/v1/models`, { headers: vkHeader }).then((r) =>
      r.json(),
    )) as { data: { id: string }[] };
    expect(models.data.map((m) => m.id)).toEqual(
      expect.arrayContaining(["ollama/llama-x", "kobe-vllm/qwen-x"]),
    );
    expect((await chat("openai/gpt-x", vkHeader)).text).toContain("pong-openai");
    expect((await chat("ollama/llama-x", vkHeader)).text).toContain("pong-openai");
    expect((await chat("kobe-vllm/qwen-x", vkHeader)).text).toContain("pong-openai");
    const anthropic = await call(
      "/anthropic/v1/messages",
      { model: "anthropic/claude-x", max_tokens: 8, messages: [{ role: "user", content: "ping" }] },
      { ...vkHeader, "anthropic-version": "2023-06-01" },
    );
    expect(anthropic.text).toContain("pong-anthropic");
    const gemini = await call(
      "/genai/v1beta/models/gemini/gemini-x:generateContent",
      { contents: [{ role: "user", parts: [{ text: "ping" }] }] },
      vkHeader,
    );
    expect(gemini.text).toContain("pong-gemini");
    // Provider keys reached the upstream; the virtual key never did.
    expect(seen.some((s) => s.includes("up-anthropic"))).toBe(true);
    expect(seen.some((s) => s.includes("up-gemini"))).toBe(true);
    expect(seen.some((s) => s.includes("sk-bf-"))).toBe(false);

    // Refusals: no key, a model or a whole provider the team has not enabled, a removed member.
    expect((await chat("openai/gpt-x", {})).status).toBe(401);
    expect((await chat("openai/not-enabled", vkHeader)).status).toBe(403);
    const narrowed = buildDesiredState(
      { providers, catalog, teams: [{ teamId, members: [userId], aliases: ["fast"] }] },
      "f".repeat(40),
    );
    expect((await reconcile(narrowed, admin, logger)).errors).toEqual([]);
    expect((await chat("kobe-vllm/qwen-x", vkHeader)).status).toBe(403);
    expect((await chat("openai/gpt-x", vkHeader)).status).toBe(200);
    // The team's last model disabled: the key is deactivated, nothing is allowed (fails closed).
    const empty = buildDesiredState(
      { providers, catalog, teams: [{ teamId, members: [userId], aliases: [] }] },
      "f".repeat(40),
    );
    expect((await reconcile(empty, admin, logger)).errors).toEqual([]);
    expect((await reconcile(empty, admin, logger)).changes).toBe(0);
    for (const model of ["openai/gpt-x", "ollama/llama-x", "kobe-vllm/qwen-x"]) {
      expect((await chat(model, vkHeader)).status, model).toBe(403);
    }
    // Enabled again: the same key works again.
    expect((await reconcile(narrowed, admin, logger)).errors).toEqual([]);
    expect((await chat("openai/gpt-x", vkHeader)).status).toBe(200);
    const removed = buildDesiredState(
      { providers, catalog, teams: [{ teamId, members: [], aliases: [] }] },
      "f".repeat(40),
    );
    expect((await reconcile(removed, admin, logger)).errors).toEqual([]);
    expect((await chat("openai/gpt-x", vkHeader)).status).toBe(401);
  }, 60_000);

  it("KOBE-1070: transcribes multipart audio with the Site's model on a member's key", async () => {
    const admin = createHttpBifrostAdmin({ baseUrl: base, username: "kaiju", password: PASSWORD });
    const teamId = randomUUID();
    const userId = randomUUID();
    const providers: ProviderInput[] = [
      { id: "openai", kind: "openai", baseUrl: up, allowPrivateNetwork: true, apiKey: "up-openai" },
      {
        id: "speech",
        kind: "openai_compatible",
        baseUrl: up,
        allowPrivateNetwork: true,
        apiKey: undefined,
      },
    ];
    const catalog = [{ alias: "fast", providerId: "openai", model: "gpt-x" }];
    // No Workspace enabled a transcription model: the sync adds the Site's to every key.
    const desired = (siteModels: string[]) =>
      buildDesiredState(
        {
          providers,
          catalog,
          teams: [{ teamId, members: [userId], aliases: ["fast"] }],
          siteModels,
        },
        "f".repeat(40),
      );
    const synced = await reconcile(
      desired(["openai/whisper-x", "kobe-speech/stt-x"]),
      admin,
      logger,
    );
    expect(synced.errors).toEqual([]);
    const vk = synced.virtualKeys.get(virtualKeyName(teamId, userId))?.value ?? "";
    const transcribe = async (model: string) => {
      const form = new FormData();
      form.append("model", model);
      form.append("response_format", "json");
      form.append("language", "en");
      form.append(
        "file",
        new Blob([Buffer.from("fake-opus")], { type: "audio/webm" }),
        "dictation.webm",
      );
      const r = await fetch(`${base}/v1/audio/transcriptions`, {
        method: "POST",
        headers: { "x-bf-vk": vk },
        body: form,
      });
      return {
        status: r.status,
        json: (await r.json().catch(() => null)) as Record<string, unknown> | null,
      };
    };
    for (const model of ["openai/whisper-x", "kobe-speech/stt-x"]) {
      const r = await transcribe(model);
      expect(r.status, model).toBe(200);
      expect(r.json?.text, model).toBe("pong-transcribed");
    }
    // Bifrost passes the duration through for the gateway's per-minute charge.
    const reported = await transcribe("openai/whisper-x");
    expect(JSON.stringify(reported.json)).toMatch(/"seconds":2\.5|"duration":2\.5/);
    expect(seen.some((s) => s.includes("/audio/transcriptions") && s.includes("up-openai"))).toBe(
      true,
    );
    // A model the key does not allow is refused; dictation off: the model leaves every key.
    expect((await transcribe("openai/other-stt")).status).toBe(403);
    expect((await reconcile(desired([]), admin, logger)).errors).toEqual([]);
    expect((await transcribe("openai/whisper-x")).status).toBe(403);
  }, 60_000);

  it("KOBE-42: enforces a member's request rate on the virtual key with logging off", async () => {
    const admin = createHttpBifrostAdmin({ baseUrl: base, username: "kaiju", password: PASSWORD });
    const teamId = randomUUID();
    const userId = randomUUID();
    const providers: ProviderInput[] = [
      { id: "openai", kind: "openai", baseUrl: up, allowPrivateNetwork: true, apiKey: "up-openai" },
    ];
    const catalog = [{ alias: "fast", providerId: "openai", model: "gpt-x" }];
    const desired = (requestsPerMinute: number) =>
      buildDesiredState(
        {
          providers,
          catalog,
          teams: [{ teamId, members: [userId], aliases: ["fast"], requestsPerMinute }],
        },
        "f".repeat(40),
      );
    const first = await reconcile(desired(2), admin, logger);
    expect(first.errors).toEqual([]);
    // The observed limit matches: nothing to change on the next pass.
    expect((await reconcile(desired(2), admin, logger)).changes).toBe(0);
    const vk = first.virtualKeys.get(virtualKeyName(teamId, userId))?.value ?? "";
    const chat = () =>
      fetch(`${base}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-bf-vk": vk },
        body: JSON.stringify({ model: "openai/gpt-x", messages: [{ role: "user", content: "x" }] }),
      }).then(async (r) => ({ status: r.status, text: await r.text() }));
    expect((await chat()).status).toBe(200);
    expect((await chat()).status).toBe(200);
    const third = await chat();
    expect(third.status).toBe(429);
    expect(third.text).toContain("rate");
    // A higher rate is pushed (a changed limit is an update) and admits calls again.
    const raised = await reconcile(desired(100), admin, logger);
    expect(raised.errors).toEqual([]);
    expect(raised.changes).toBeGreaterThan(0);
  }, 60_000);

  it("KOBE-265: an install synced under kobe-install converges on the site customer", async () => {
    const admin = createHttpBifrostAdmin({ baseUrl: base, username: "kaiju", password: PASSWORD });
    const teams = [0, 1, 2].map(() => ({
      teamId: randomUUID(),
      members: [randomUUID(), randomUUID()],
      aliases: [],
    }));
    const desired = buildDesiredState({ providers: [], catalog: [], teams }, "f".repeat(40));
    const old = { ...desired, customer: { name: "kobe-install", limits: undefined } };
    const before = await reconcile(old, admin, logger);
    expect(before.errors).toEqual([]);
    const [legacy] = await admin.listCustomers();
    // KOBE-256 added an empty customer under the site's name and its move left every team behind
    // (Bifrost v2.2.5 kept a team's customer on update; since v2.6.0 the move would take effect,
    // so the stranded state is built directly instead of through the move).
    await admin.addCustomer(SITE_CUSTOMER);
    expect((await admin.listTeams()).map((t) => t.customerId)).toEqual(teams.map(() => legacy?.id));

    const first = await reconcile(desired, admin, logger);
    expect(first.errors).toEqual([]);
    expect(await admin.listCustomers()).toEqual([{ id: legacy?.id, name: SITE_CUSTOMER }]);
    expect((await admin.listTeams()).map((t) => t.customerId)).toEqual(teams.map(() => legacy?.id));
    const second = await reconcile(desired, admin, logger);
    expect(second.changes).toBe(0);
    expect(second.virtualKeys).toEqual(before.virtualKeys);
  }, 60_000);
});
