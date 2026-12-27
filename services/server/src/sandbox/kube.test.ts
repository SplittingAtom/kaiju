import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { waitFor } from "@kaiju/protocol/testing";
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

describe("createKubeClient list options (KOBE-950 ac-3)", () => {
  async function withApi(
    handle: (url: URL, res: ServerResponse) => void,
    run: (
      kube: ReturnType<typeof createKubeClient>,
      seen: { closed: () => number },
    ) => Promise<void>,
  ): Promise<{ urls: URL[]; closed: number }> {
    const urls: URL[] = [];
    let closed = 0;
    const server = createHttpServer((req, res) => {
      const url = new URL(req.url ?? "", "http://x");
      res.on("close", () => {
        if (!res.writableEnded) closed++;
      });
      res.setHeader("content-type", "application/json");
      if (url.pathname === "/api/v1") {
        res.end(
          JSON.stringify({
            kind: "APIResourceList",
            groupVersion: "v1",
            resources: [{ name: "pods", kind: "Pod", namespaced: true, verbs: ["list"] }],
          }),
        );
        return;
      }
      urls.push(url);
      handle(url, res);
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
      await run(createKubeClient("kaiju-server", 5_000), { closed: () => closed });
    } finally {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
    return { urls, closed };
  }

  const podItem = (name: string) => ({ apiVersion: "v1", kind: "Pod", metadata: { name } });

  it("aborts the request itself when the signal fires", async () => {
    const { closed } = await withApi(
      () => undefined, // never answers
      async (kube, seen) => {
        const started = Date.now();
        await expect(
          kube.list("v1", "Pod", "n", undefined, { signal: AbortSignal.timeout(100) }),
        ).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(2_000);
        await waitFor(() => seen.closed() > 0, "the server to see the connection go");
      },
    );
    expect(closed).toBe(1);
  });

  it("pages with limit and continue, and refuses past maxItems", async () => {
    const pages: Record<string, { items: unknown[]; next?: string }> = {
      "": { items: [podItem("a"), podItem("b")], next: "c1" },
      c1: { items: [podItem("c")] },
    };
    const handle = (url: URL, res: ServerResponse) => {
      const page = pages[url.searchParams.get("continue") ?? ""];
      res.end(
        JSON.stringify({
          apiVersion: "v1",
          kind: "PodList",
          metadata: page?.next ? { continue: page.next } : {},
          items: page?.items ?? [],
        }),
      );
    };
    const { urls } = await withApi(handle, async (kube) => {
      const items = await kube.list("v1", "Pod", "n", undefined, { pageSize: 2 });
      expect(items.map((i) => i.metadata.name)).toEqual(["a", "b", "c"]);
    });
    expect(urls.map((u) => [u.searchParams.get("limit"), u.searchParams.get("continue")])).toEqual([
      ["2", null],
      ["2", "c1"],
    ]);
    await withApi(handle, async (kube) => {
      await expect(
        kube.list("v1", "Pod", "n", undefined, { pageSize: 2, maxItems: 2 }),
      ).rejects.toThrow(/more than 2/);
    });
  });
});
