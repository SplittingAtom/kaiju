import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../testing/must";
import * as site from "./team/site-credentials";
import { setMemberSiteCredentials } from "./team/connectors";

/** KOBE-934: a member's Site credentials and the Workspace switch, as the web client sends them. */
function stub(status: number, body?: unknown) {
  const fetchFn = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(body === undefined ? null : JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetchFn);
  return fetchFn;
}
afterEach(() => vi.unstubAllGlobals());

const TEAM = "0b4f1c2e-1111-4a2b-9c3d-123456789abc";
const CRED = {
  connector_id: "c 1",
  hint: "…cdef",
  kind: "api_key",
  expires_at: null,
  refreshable: false,
  created_at: "2026-12-09T10:00:00Z",
  updated_at: "2026-12-09T10:00:00Z",
};
const header = (init: RequestInit | undefined) => new Headers(init?.headers).get("x-kaiju-team");

describe("Site credentials API (KOBE-934)", () => {
  it("lists the caller's Site credentials camelized, with the Workspace header", async () => {
    const fetchFn = stub(200, { credentials: [CRED] });
    const res = await site.listSiteCredentials(TEAM);
    expect(res).toMatchObject({ ok: true, data: [{ connectorId: "c 1", expiresAt: null }] });
    const [url, init] = must(fetchFn.mock.calls[0]);
    expect(url).toBe("/v1/site-credentials");
    expect(header(init)).toBe(TEAM);
  });

  it("sets a key with a snake_case body and URL-encodes the connector id", async () => {
    const fetchFn = stub(201, { credential: CRED });
    const res = await site.saveSiteCredential(TEAM, "c 1", "sk-live-0123456789");
    expect(res).toMatchObject({ ok: true, data: { hint: "…cdef" } });
    const [url, init] = must(fetchFn.mock.calls[0]);
    expect(url).toBe("/v1/site-credentials/c%201");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ api_key: "sk-live-0123456789" });
  });

  it("removes, promotes and starts an OAuth sign-in", async () => {
    let fetchFn = stub(204);
    await site.removeSiteCredential(TEAM, "c 1");
    let [url, init] = must(fetchFn.mock.calls[0]);
    expect([url, init?.method]).toEqual(["/v1/site-credentials/c%201", "DELETE"]);

    fetchFn = stub(201, { credential: CRED });
    const promoted = await site.promoteToSite(TEAM, "c 1");
    expect(promoted).toMatchObject({ ok: true, data: { connectorId: "c 1" } });
    [url, init] = must(fetchFn.mock.calls[0]);
    expect([url, init?.method]).toEqual(["/v1/site-credentials/c%201/promote", "POST"]);
    expect(header(init)).toBe(TEAM);

    fetchFn = stub(200, { authorization_url: "https://auth.example/authorize" });
    const started = await site.startSiteOauth(TEAM, "c 1");
    expect(started).toMatchObject({ ok: true, data: "https://auth.example/authorize" });
    [url, init] = must(fetchFn.mock.calls[0]);
    expect([url, init?.method]).toEqual(["/v1/site-credentials/c%201/oauth/start", "POST"]);
    expect(JSON.parse(String(init?.body))).toEqual({});
  });

  it("passes the server's refusal through", async () => {
    stub(409, { code: "site_credential_exists", message: "You already have a Site credential." });
    const res = await site.promoteToSite(TEAM, "c-1");
    expect(res).toMatchObject({ ok: false, error: { code: "site_credential_exists" } });
  });
});

describe("the Workspace switch (KOBE-934)", () => {
  it("PUTs enabled to member-site-credentials and returns the connector", async () => {
    const fetchFn = stub(200, { connector: { id: "c-1", member_site_credentials: false } });
    const res = await setMemberSiteCredentials(TEAM, "c-1", false);
    expect(res).toMatchObject({ ok: true, data: { memberSiteCredentials: false } });
    const [url, init] = must(fetchFn.mock.calls[0]);
    expect(url).toBe("/v1/team/connectors/c-1/member-site-credentials");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ enabled: false });
    expect(header(init)).toBe(TEAM);
  });
});
