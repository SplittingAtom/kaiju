import { describe, expect, it, vi } from "vitest";
import { apiRequest, errorKind } from "./client";
import { TEAM_HEADER } from "../teams";
import { must } from "../testing/must";

function respond(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", ...headers },
      }),
  );
}

describe("apiRequest", () => {
  it("GETs same-origin JSON and camelizes keys", async () => {
    const fetchFn = respond(200, { owner_user_id: "u", nested: [{ created_at: "x" }] });
    const res = await apiRequest("/v1/x", { fetchFn });
    expect(res).toEqual({
      ok: true,
      status: 200,
      data: { ownerUserId: "u", nested: [{ createdAt: "x" }] },
    });
    const [url, init] = must(fetchFn.mock.calls[0]);
    expect(url).toBe("/v1/x");
    expect(init).toMatchObject({ method: "GET", credentials: "same-origin" });
  });

  it("sends JSON bodies as given (wire casing) and the team header when asked", async () => {
    const fetchFn = respond(204);
    const res = await apiRequest("/v1/team/members/u1", {
      method: "PATCH",
      json: { role: "contributor" },
      teamId: "t-1",
      fetchFn,
    });
    expect(res).toEqual({ ok: true, status: 204, data: undefined });
    const init = must(must(fetchFn.mock.calls[0])[1]);
    const headers = new Headers(init.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get(TEAM_HEADER)).toBe("t-1");
    // The old name too for one release, for a server pod from before the rename (KOBE-749).
    expect(headers.get("x-kobe-team")).toBe("t-1");
    expect(init.body).toBe('{"role":"contributor"}');
  });

  it("refuses absolute or protocol-relative URLs (API calls stay on this origin)", async () => {
    const fetchFn = respond(200, {});
    await expect(apiRequest("https://evil.example/v1/x", { fetchFn })).rejects.toThrow();
    await expect(apiRequest("//evil.example/v1/x", { fetchFn })).rejects.toThrow();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("passes the server's message through for 4xx", async () => {
    const res = await apiRequest("/v1/x", {
      fetchFn: respond(409, {
        code: "last_team_admin",
        message: "A team needs at least one team admin.",
      }),
    });
    expect(res).toEqual({
      ok: false,
      error: {
        status: 409,
        code: "last_team_admin",
        message: "A team needs at least one team admin.",
      },
    });
  });

  it.each([
    [
      401,
      { code: "unauthenticated", message: "Sign in to continue." },
      "unauthenticated",
      /sign in/i,
    ],
    [403, { code: "forbidden" }, "forbidden", /permission/i],
    [404, undefined, "not_found", /not found/i],
    [500, { code: "boom", message: "stack trace: secret" }, "server_error", /HTTP 500/],
  ])("maps HTTP %i to a friendly error", async (status, body, code, message) => {
    const res = await apiRequest("/v1/x", { fetchFn: respond(status, body) });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe(code);
    expect(res.error.message).toMatch(message);
    expect(res.error.message).not.toMatch(/secret/);
  });

  it("keeps the isolation_runtime_missing 503 recognisable", async () => {
    const res = await apiRequest("/v1/x", {
      fetchFn: respond(503, {
        code: "isolation_runtime_missing",
        message: "Isolation runtime missing: agents are disabled.",
      }),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatchObject({ status: 503, code: "isolation_runtime_missing" });
    expect(errorKind(res.error)).toBe("isolation");
  });

  it("keeps a shown 5xx code's details when asked, never another 5xx's (KOBE-761)", async () => {
    const rate = await apiRequest("/v1/x", {
      errorDetails: true,
      fetchFn: respond(503, {
        code: "host_rate_limited",
        message: "The git host's rate limit is used up.",
        test: { code: "rate_limited", retry_at: "2026-11-22T10:00:00.000Z" },
      }),
    });
    expect(rate.ok).toBe(false);
    if (rate.ok) return;
    expect(rate.error).toMatchObject({
      code: "host_rate_limited",
      details: { test: { code: "rate_limited", retryAt: "2026-11-22T10:00:00.000Z" } },
    });
    const other = await apiRequest("/v1/x", {
      errorDetails: true,
      fetchFn: respond(500, { code: "boom", message: "internal", stack: "secret" }),
    });
    expect(other.ok).toBe(false);
    if (other.ok) return;
    expect(other.error.details).toBeUndefined();
    expect(other.error.code).toBe("server_error");
  });

  it("reports a network failure without throwing, after one retry of a GET (KOBE-1155)", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const res = await apiRequest("/v1/x", { fetchFn });
    expect(res).toMatchObject({ ok: false, error: { status: 0, code: "network_error" } });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("a GET whose first try gets no answer is answered by the retry (KOBE-1155)", async () => {
    let n = 0;
    const fetchFn = vi.fn(async () => {
      n += 1;
      if (n === 1) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ a_b: 1 }), { status: 200 });
    });
    expect(await apiRequest("/v1/x", { fetchFn })).toEqual({
      ok: true,
      status: 200,
      data: { aB: 1 },
    });
  });

  it("repeats a POST only when it carries an Idempotency-Key (KOBE-1155)", async () => {
    const plain = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await apiRequest("/v1/x", { fetchFn: plain, method: "POST", json: {} });
    expect(plain).toHaveBeenCalledTimes(1);
    const keyed = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await apiRequest("/v1/x", { fetchFn: keyed, method: "POST", json: {}, idempotencyKey: "k" });
    expect(keyed).toHaveBeenCalledTimes(2);
  });

  it("an aborted request is 'aborted', never 'Kaiju is unreachable' (KOBE-1155)", async () => {
    const ctl = new AbortController();
    const fetchFn = vi.fn(async () => {
      ctl.abort();
      throw new DOMException("The operation was aborted.", "AbortError");
    });
    const res = await apiRequest("/v1/x", { fetchFn, signal: ctl.signal });
    expect(res).toEqual({
      ok: false,
      error: { status: 0, code: "aborted", message: "The request was cancelled." },
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("a body cut off mid-read is a network failure, not a thrown error (KOBE-1155)", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.error(new TypeError("network error"));
            },
          }),
          { status: 200 },
        ),
    );
    const res = await apiRequest("/v1/x", { fetchFn });
    expect(res).toMatchObject({ ok: false, error: { status: 0, code: "network_error" } });
  });

  it("tolerates a non-JSON error body", async () => {
    const fetchFn = vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 }));
    const res = await apiRequest("/v1/x", { fetchFn });
    expect(res).toMatchObject({ ok: false, error: { status: 502, code: "server_error" } });
  });
});

describe("apiRequest for runs (KOBE-32)", () => {
  it("sends Idempotency-Key when given", async () => {
    const fetchFn = respond(201, { run_id: "r", queued: false });
    await apiRequest("/v1/threads/t/messages", {
      method: "POST",
      json: {},
      idempotencyKey: "k-1",
      fetchFn,
    });
    const headers = new Headers(must(must(fetchFn.mock.calls[0])[1]).headers);
    expect(headers.get("idempotency-key")).toBe("k-1");
  });

  it.each(["isolation_unavailable", "sandbox_unavailable", "search_timeout"])(
    "shows the server's message for the 503 %s (written for people)",
    async (code) => {
      const res = await apiRequest("/v1/x", {
        fetchFn: respond(503, { code, message: `msg ${code}` }),
      });
      expect(res).toMatchObject({
        ok: false,
        error: { status: 503, code, message: `msg ${code}` },
      });
    },
  );
});

describe("errorKind", () => {
  it.each([
    [{ status: 401, code: "unauthenticated" }, "signIn"],
    [{ status: 403, code: "forbidden" }, "forbidden"],
    [{ status: 403, code: "not_a_team_member" }, "forbidden"],
    [{ status: 409, code: "no_active_team" }, "chooseTeam"],
    [{ status: 409, code: "team_mismatch" }, "reload"],
    [{ status: 404, code: "not_found" }, "notFound"],
    [{ status: 503, code: "isolation_runtime_missing" }, "isolation"],
    [{ status: 503, code: "isolation_unavailable" }, "isolation"],
    [{ status: 409, code: "slug_taken" }, "other"],
  ] as const)("%j → %s", (error, kind) => {
    expect(errorKind({ ...error, message: "" })).toBe(kind);
  });
});

describe("a Workspace that turned read-only (KOBE-791)", () => {
  it("shows the server's message and tells the page to read the active team again", async () => {
    const target = new EventTarget();
    const heard = vi.fn();
    target.addEventListener("kaiju:workspace-state", heard);
    vi.stubGlobal("window", target);
    try {
      const message =
        "This workspace is scheduled for deletion and is read-only. You can still read it and download your export.";
      const res = await apiRequest("/v1/threads", {
        method: "POST",
        json: {},
        fetchFn: respond(409, { code: "workspace_pending_deletion", message }),
      });
      expect(res).toEqual({
        ok: false,
        error: { status: 409, code: "workspace_pending_deletion", message },
      });
      expect(heard).toHaveBeenCalledTimes(1);
      await apiRequest("/v1/threads", { fetchFn: respond(409, { code: "conflict" }) });
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
