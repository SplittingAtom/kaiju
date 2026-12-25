import { describe, expect, it } from "vitest";
import { absoluteName, absoluteResolver, type DnsQueries } from "./resolve.js";

/**
 * A stub DNS that behaves like a pod's resolver with search domains: a relative name is tried
 * with `.ns.svc.cluster.local` and friends appended, an absolute one (trailing dot) only as is.
 */
function podDns(): { queries: DnsQueries; asked: string[] } {
  const asked: string[] = [];
  const records: Record<string, string[]> = {
    "kaiju-postgres-rw.kaiju.svc.cluster.local.": ["10.43.0.5"],
    "mcp.example.com.": ["93.184.216.34"],
  };
  const search = ["kaiju.svc.cluster.local", "svc.cluster.local", "cluster.local"];
  const answer = (name: string): string[] => {
    if (name.endsWith(".")) return records[name] ?? [];
    for (const domain of search) {
      const hit = records[`${name}.${domain}.`];
      if (hit) return hit;
    }
    return records[`${name}.`] ?? [];
  };
  const query = (family: 4 | 6) => async (name: string) => {
    asked.push(name);
    const found = answer(name).filter((a) => (family === 6) === a.includes(":"));
    if (found.length === 0) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    return found;
  };
  return { queries: { resolve4: query(4), resolve6: query(6) }, asked };
}

describe("absoluteName (KOBE-1100)", () => {
  it("adds the root dot to a name, once", () => {
    expect(absoluteName("mcp.example.com")).toBe("mcp.example.com.");
    expect(absoluteName("mcp.example.com.")).toBe("mcp.example.com.");
    expect(absoluteName("kaiju-postgres-rw")).toBe("kaiju-postgres-rw.");
  });

  it("leaves address literals alone", () => {
    expect(absoluteName("192.0.2.1")).toBe("192.0.2.1");
    expect(absoluteName("2001:db8::1")).toBe("2001:db8::1");
  });
});

describe("absoluteResolver (KOBE-1100)", () => {
  it("refuses a short name: search domains never complete it", async () => {
    const { queries, asked } = podDns();
    const resolve = absoluteResolver({ timeoutMs: 1000, queries });
    await expect(resolve("kaiju-postgres-rw")).rejects.toThrow(/no addresses/);
    expect(asked.every((n) => n === "kaiju-postgres-rw.")).toBe(true);
  });

  it("refuses a name that resolves only through a search domain", async () => {
    const { queries } = podDns();
    const resolve = absoluteResolver({ timeoutMs: 1000, queries });
    await expect(resolve("kaiju-postgres-rw.kaiju")).rejects.toThrow(/no addresses/);
  });

  it("resolves a public name as an absolute name", async () => {
    const { queries, asked } = podDns();
    const resolve = absoluteResolver({ timeoutMs: 1000, queries });
    await expect(resolve("mcp.example.com")).resolves.toEqual(["93.184.216.34"]);
    expect(new Set(asked)).toEqual(new Set(["mcp.example.com."]));
  });

  it("does not echo the name in its error (it may come from a URL with a key)", async () => {
    const { queries } = podDns();
    const resolve = absoluteResolver({ timeoutMs: 1000, queries });
    await expect(resolve("secret-host")).rejects.not.toThrow(/secret-host/);
  });

  it("returns an address literal without a query", async () => {
    const { queries, asked } = podDns();
    const resolve = absoluteResolver({ timeoutMs: 1000, queries });
    await expect(resolve("192.0.2.1")).resolves.toEqual(["192.0.2.1"]);
    expect(asked).toEqual([]);
  });
});
