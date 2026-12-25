import { describe, expect, it, vi } from "vitest";
import {
  checkConnectorUrl,
  connectorResolver,
  RESOLVE_TIMEOUT_MS,
  type ConnectorUrlPolicy,
} from "./url-policy.js";

const resolving =
  (...addresses: string[]) =>
  async () =>
    addresses;
const policy = (over: Partial<ConnectorUrlPolicy> = {}): ConnectorUrlPolicy => ({
  allowHttp: false,
  allowedPorts: [443],
  allowedInternalCidrs: [],
  deniedCidrs: [],
  resolve: resolving("93.184.216.34"),
  ...over,
});

describe("checkConnectorUrl", () => {
  it("accepts a public https URL and normalizes it", async () => {
    const r = await checkConnectorUrl("https://MCP.Example.com/mcp", policy());
    expect(r).toEqual({ ok: true, url: "https://mcp.example.com/mcp" });
  });

  it.each([
    ["http://mcp.example.com/mcp", "https_required"],
    ["ftp://mcp.example.com/mcp", "https_required"],
    ["not a url", "invalid_url"],
    ["https://user:pw@mcp.example.com/mcp", "credentials_in_url"],
    ["https://mcp.example.com/mcp#frag", "invalid_url"],
    ["https://mcp.example.com/mcp?key=abc", "query_in_url"],
    ["https://mcp.example.com/mcp?", "query_in_url"],
    ["https://mcp.example.com:8443/mcp", "port_not_allowed"],
  ])("refuses %s", async (url, code) => {
    const r = await checkConnectorUrl(url, policy());
    expect(r).toMatchObject({ ok: false, code });
  });

  it.each([
    "https://127.0.0.1/mcp",
    "https://10.1.2.3/mcp",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/mcp",
    "https://[fe80::1]/mcp",
    "https://[::ffff:10.0.0.1]/mcp",
  ])("refuses literal address %s", async (url) => {
    const r = await checkConnectorUrl(url, policy());
    expect(r).toMatchObject({ ok: false, code: "address_not_allowed" });
  });

  it("refuses a name that resolves to any private address", async () => {
    const r = await checkConnectorUrl(
      "https://mcp.example.com/mcp",
      policy({ resolve: resolving("93.184.216.34", "10.0.0.5") }),
    );
    expect(r).toMatchObject({ ok: false, code: "address_not_allowed" });
  });

  it("refuses a name that does not resolve", async () => {
    const r = await checkConnectorUrl(
      "https://nope.example.com/mcp",
      policy({
        resolve: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    );
    expect(r).toMatchObject({ ok: false, code: "host_unresolvable" });
  });

  it("allows an internal target the operator listed, and the extra denied ranges", async () => {
    const internal = policy({
      allowedInternalCidrs: ["10.0.5.0/24"],
      resolve: resolving("10.0.5.7"),
    });
    expect(await checkConnectorUrl("https://mcp.corp.test/mcp", internal)).toMatchObject({
      ok: true,
    });
    const denied = policy({ deniedCidrs: ["93.184.216.0/24"] });
    expect(await checkConnectorUrl("https://mcp.example.com/mcp", denied)).toMatchObject({
      ok: false,
      code: "address_not_allowed",
    });
  });

  it("accepts http only with the dev flag, still address-checked", async () => {
    const dev = policy({ allowHttp: true, allowedPorts: [443, 80] });
    expect(await checkConnectorUrl("http://mcp.example.com/mcp", dev)).toMatchObject({ ok: true });
    expect(await checkConnectorUrl("http://127.0.0.1/mcp", dev)).toMatchObject({
      ok: false,
      code: "address_not_allowed",
    });
  });
});

describe("checkConnectorUrl DNS deadline", () => {
  it("gives up on a lookup that never answers", async () => {
    vi.useFakeTimers();
    try {
      const pending = checkConnectorUrl(
        "https://slow.example.com/mcp",
        policy({ resolve: () => new Promise<string[]>(() => undefined) }),
      );
      await vi.advanceTimersByTimeAsync(RESOLVE_TIMEOUT_MS + 1);
      expect(await pending).toMatchObject({ ok: false, code: "host_unresolvable" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("connector host resolution (KOBE-1100)", () => {
  // A stub pod resolver: relative names get the cluster search domains, absolute ones do not.
  const records: Record<string, string> = {
    "kaiju-postgres-rw.kaiju.svc.cluster.local.": "10.43.0.5",
    "mcp.example.com.": "93.184.216.34",
  };
  const search = ["kaiju.svc.cluster.local", "svc.cluster.local", "cluster.local"];
  const asked: string[] = [];
  const resolve4 = async (name: string) => {
    asked.push(name);
    const hit = name.endsWith(".")
      ? records[name]
      : search.map((d) => records[`${name}.${d}.`]).find(Boolean);
    if (!hit) throw new Error("ENOTFOUND");
    return [hit];
  };
  const resolve6 = async (): Promise<string[]> => {
    throw new Error("ENODATA");
  };
  // allowedInternalCidrs covers the cluster address, so only resolution can refuse the name.
  const internal = policy({
    allowedInternalCidrs: ["10.43.0.0/16"],
    resolve: connectorResolver({ resolve4, resolve6 }),
  });

  it("refuses a short name that only search domains would complete", async () => {
    const r = await checkConnectorUrl("https://kaiju-postgres-rw/mcp", internal);
    expect(r).toMatchObject({ ok: false, code: "host_unresolvable" });
  });

  it("refuses a partial name that resolves only through a search domain", async () => {
    const r = await checkConnectorUrl("https://kaiju-postgres-rw.kaiju/mcp", internal);
    expect(r).toMatchObject({ ok: false, code: "host_unresolvable" });
  });

  it("accepts a public name, queried as an absolute name", async () => {
    asked.length = 0;
    const r = await checkConnectorUrl("https://mcp.example.com/mcp", internal);
    expect(r).toEqual({ ok: true, url: "https://mcp.example.com/mcp" });
    expect(asked).toEqual(["mcp.example.com."]);
  });

  it("keeps the address rules: a private address is still refused", async () => {
    const r = await checkConnectorUrl(
      "https://kaiju-postgres-rw.kaiju.svc.cluster.local/mcp",
      policy({ resolve: connectorResolver({ resolve4, resolve6 }) }),
    );
    expect(r).toMatchObject({ ok: false, code: "address_not_allowed" });
  });
});
