import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { KUBE_API_TIMEOUT_MS, createKubeClient, statusMessage } from "./kube.js";

describe("statusMessage", () => {
  const denied =
    "namespaces \"kaiju-admission-probe\" is forbidden: ValidatingAdmissionPolicy 'x' denied request: Kaiju may only manage kaiju-team-* namespaces, not kaiju-admission-probe";

  it("reads the message of a Status sent as raw JSON text (client-node v2)", () => {
    expect(
      statusMessage(
        JSON.stringify({ kind: "Status", status: "Failure", message: denied, code: 403 }),
      ),
    ).toBe(denied);
  });

  it("reads a parsed Status, and falls back to plain text or undefined", () => {
    expect(statusMessage({ message: "x" })).toBe("x");
    expect(statusMessage("upstream connect error")).toBe("upstream connect error");
    expect(statusMessage(undefined)).toBeUndefined();
    expect(statusMessage("")).toBeUndefined();
  });
});

describe("createKubeClient timeouts (KOBE-732)", () => {
  // Calls made under a row or legal-hold lock (hibernation, volume deletes) must be bounded.
  it("gives up on an API server that accepts and never answers", async () => {
    expect(KUBE_API_TIMEOUT_MS).toBe(10_000);
    const sockets: Socket[] = [];
    const server = createServer((s) => {
      sockets.push(s);
      s.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const dir = mkdtempSync(join(tmpdir(), "kaiju-kube-"));
    const file = join(dir, "config");
    writeFileSync(
      file,
      [
        "apiVersion: v1",
        "kind: Config",
        "clusters: [{name: c, cluster: {server: 'http://127.0.0.1:" +
          address.port +
          "', insecure-skip-tls-verify: true}}]",
        "users: [{name: u, user: {token: t}}]",
        "contexts: [{name: x, context: {cluster: c, user: u}}]",
        "current-context: x",
      ].join("\n"),
    );
    vi.stubEnv("KUBECONFIG", file);
    try {
      const kube = createKubeClient("kaiju-server", 300);
      const started = Date.now();
      await expect(
        kube.get({ apiVersion: "v1", kind: "Pod", name: "p", namespace: "n" }),
      ).rejects.toThrow(/timed out after 300 ms/);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      vi.unstubAllEnvs();
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("createKubeClient delete options (KOBE-795 review M3)", () => {
  // The admission self-check dry-runs a delete of the release namespace: only `dryRun=All` keeps
  // it from deleting Kaiju's own namespace, so the query parameter is pinned against a stub API.
  async function withStubApi(
    run: (kube: ReturnType<typeof createKubeClient>) => Promise<void>,
  ): Promise<{ method: string; url: string; body: string }[]> {
    const seen: { method: string; url: string; body: string }[] = [];
    const server = createHttpServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        seen.push({ method: req.method ?? "", url: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        if (req.method === "GET" && req.url?.startsWith("/api/v1")) {
          res.end(
            JSON.stringify({
              kind: "APIResourceList",
              groupVersion: "v1",
              resources: [{ name: "namespaces", kind: "Namespace", namespaced: false, verbs: [] }],
            }),
          );
          return;
        }
        res.end(JSON.stringify({ kind: "Status", apiVersion: "v1", status: "Success" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const dir = mkdtempSync(join(tmpdir(), "kaiju-kube-"));
    const file = join(dir, "config");
    writeFileSync(
      file,
      [
        "apiVersion: v1",
        "kind: Config",
        `clusters: [{name: c, cluster: {server: 'http://127.0.0.1:${address.port}', insecure-skip-tls-verify: true}}]`,
        "users: [{name: u, user: {token: t}}]",
        "contexts: [{name: x, context: {cluster: c, user: u}}]",
        "current-context: x",
      ].join("\n"),
    );
    vi.stubEnv("KUBECONFIG", file);
    try {
      await run(createKubeClient("kaiju-server", 5_000));
    } finally {
      vi.unstubAllEnvs();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
    return seen.filter((r) => r.method === "DELETE");
  }

  it("sends dryRun=All for a dry-run delete, and no dryRun for a real one", async () => {
    const deletes = await withStubApi(async (kube) => {
      await kube.delete({ apiVersion: "v1", kind: "Namespace", name: "kaiju" }, { dryRun: true });
    });
    expect(deletes).toHaveLength(1);
    const url = new URL(deletes[0]?.url ?? "", "http://x");
    expect(url.pathname).toBe("/api/v1/namespaces/kaiju");
    expect(url.searchParams.get("dryRun")).toBe("All");
  });

  it("sends the preconditions and Foreground propagation of a team namespace delete", async () => {
    const deletes = await withStubApi(async (kube) => {
      await kube.delete(
        { apiVersion: "v1", kind: "Namespace", name: "kaiju-team-a" },
        { preconditions: { uid: "u-1", resourceVersion: "7" }, propagationPolicy: "Foreground" },
      );
    });
    expect(deletes).toHaveLength(1);
    const url = new URL(deletes[0]?.url ?? "", "http://x");
    expect(url.searchParams.get("dryRun")).toBeNull();
    expect(url.searchParams.get("propagationPolicy")).toBe("Foreground");
    expect(JSON.parse(deletes[0]?.body ?? "{}")).toMatchObject({
      preconditions: { uid: "u-1", resourceVersion: "7" },
    });
  });
});
