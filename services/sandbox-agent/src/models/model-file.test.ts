import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseModelFile } from "../kaiju-models/protocol.js";
import { ModelFile } from "./model-file.js";

const RUN = "3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6072";
let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("ModelFile (agent side)", () => {
  it("writes a file the extension parses, private to the user, with no temp file left", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "kaiju-model-file-"));
    const file = new ModelFile(path.join(dir, "model.json"), {
      gatewayUrl: "http://model-gateway.kaiju.internal:80",
      model: { gatewayModel: "openai/gpt-fake", api: "openai-completions" },
      token: "t".repeat(40),
      runId: null,
    });
    await file.create();
    const parsed = parseModelFile(await readFile(file.path, "utf8"));
    expect(parsed).toEqual({
      v: 1,
      gateway_url: "http://model-gateway.kaiju.internal:80",
      model: { gateway_model: "openai/gpt-fake", api: "openai-completions" },
      token: "t".repeat(40),
      run_id: null,
    });
    expect((await stat(file.path)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["model.json"]);
  });

  it("updates run id, token and model in order, and skips no-op updates", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "kaiju-model-file-"));
    const file = new ModelFile(path.join(dir, "model.json"), {
      gatewayUrl: "http://gw",
      model: null,
      token: "t".repeat(40),
      runId: null,
    });
    await file.create();
    const writes = [
      file.update({ runId: RUN, model: { gatewayModel: "a/b", api: "anthropic-messages" } }),
      file.update({ token: "u".repeat(40) }),
      file.update({ runId: null }),
    ];
    await Promise.all(writes);
    expect(parseModelFile(await readFile(file.path, "utf8"))).toMatchObject({
      model: { gateway_model: "a/b", api: "anthropic-messages" },
      token: "u".repeat(40),
      run_id: null,
    });
    const before = await stat(file.path);
    // eslint-disable-next-line kaiju/no-test-sleep -- mtime resolution: a rewrite now would show as a new mtime
    await new Promise((r) => setTimeout(r, 20));
    await file.update({ token: "u".repeat(40) });
    expect((await stat(file.path)).mtimeMs).toBe(before.mtimeMs);
  });

  it("writes the model's limits and rewrites when only they change (KOBE-259)", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "kaiju-model-file-"));
    const model = { gatewayModel: "ollama/glm-5.3", api: "openai-completions" } as const;
    const file = new ModelFile(path.join(dir, "model.json"), {
      gatewayUrl: "http://gw",
      model: { ...model, limits: { maxOutputTokens: 32_768, contextWindow: 200_000 } },
      token: "t".repeat(40),
      runId: null,
    });
    await file.create();
    expect(parseModelFile(await readFile(file.path, "utf8")).model).toEqual({
      gateway_model: "ollama/glm-5.3",
      api: "openai-completions",
      max_output_tokens: 32_768,
      context_window: 200_000,
    });
    await file.update({
      model: { ...model, limits: { maxOutputTokens: 65_536, contextWindow: 200_000 } },
    });
    expect(parseModelFile(await readFile(file.path, "utf8")).model).toMatchObject({
      max_output_tokens: 65_536,
    });
    await file.update({ model });
    expect(parseModelFile(await readFile(file.path, "utf8")).model).toEqual({
      gateway_model: "ollama/glm-5.3",
      api: "openai-completions",
    });
  });

  it("writes whether the model accepts images and rewrites when only that changes (KOBE-1144)", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "kaiju-model-file-"));
    const model = { gatewayModel: "ollama/glm-5.3", api: "openai-completions" } as const;
    const file = new ModelFile(path.join(dir, "model.json"), {
      gatewayUrl: "http://gw",
      model: { ...model, acceptsImages: false },
      token: "t".repeat(40),
      runId: null,
    });
    await file.create();
    expect(parseModelFile(await readFile(file.path, "utf8")).model).toEqual({
      gateway_model: "ollama/glm-5.3",
      api: "openai-completions",
      accepts_images: false,
    });
    await file.update({ model: { ...model, acceptsImages: true } });
    expect(parseModelFile(await readFile(file.path, "utf8")).model).toMatchObject({
      accepts_images: true,
    });
    await file.update({ model });
    expect(parseModelFile(await readFile(file.path, "utf8")).model).toEqual({
      gateway_model: "ollama/glm-5.3",
      api: "openai-completions",
    });
  });

  it("never follows a symlink at the file path, leaves no temp file, and verifies its own writes", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "kaiju-model-file-"));
    const victim = path.join(dir, "victim");
    await writeFile(victim, "untouched");
    await symlink(victim, path.join(dir, "model.json"));
    const file = new ModelFile(path.join(dir, "model.json"), {
      gatewayUrl: "http://gw",
      model: null,
      token: "t".repeat(40),
      runId: null,
    });
    expect(await file.verify()).toBe(false);
    await file.create();
    expect(await readFile(victim, "utf8")).toBe("untouched");
    expect((await stat(path.join(dir, "model.json"))).isSymbolicLink()).toBe(false);
    expect((await readdir(dir)).sort()).toEqual(["model.json", "victim"]);
    expect(await file.verify()).toBe(true);
    // Another process rewrote it (even with valid content): the tripwire sees it.
    await writeFile(
      path.join(dir, "model.json"),
      `${await readFile(path.join(dir, "model.json"), "utf8")} `,
    );
    expect(await file.verify()).toBe(false);
    await file.update({ token: "u".repeat(40) });
    expect(await file.verify()).toBe(true);
  });

  it("rewrites after a failed write even for an identical update (nothing stays stale)", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "kaiju-model-file-"));
    const file = new ModelFile(path.join(dir, "missing", "model.json"), {
      gatewayUrl: "http://gw",
      model: null,
      token: "t".repeat(40),
      runId: null,
    });
    await expect(file.create()).rejects.toThrow();
    await expect(file.update({ token: "u".repeat(40) })).rejects.toThrow();
    await mkdir(path.join(dir, "missing"));
    await file.update({ token: "u".repeat(40) });
    expect(parseModelFile(await readFile(file.path, "utf8")).token).toBe("u".repeat(40));
  });
});
