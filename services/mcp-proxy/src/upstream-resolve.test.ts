import { describe, expect, it } from "vitest";
import { upstreamResolver } from "./upstream.js";

/** A stub pod resolver: relative names get the cluster search domains, absolute ones do not. */
function podDns() {
  const asked: string[] = [];
  const records: Record<string, string[]> = {
    "kaiju-postgres-rw.kaiju.svc.cluster.local.": ["10.43.0.5"],
    "mcp.example.com.": ["93.184.216.34", "2606:2800:220:1::1"],
  };
  const search = ["kaiju.svc.cluster.local", "svc.cluster.local", "cluster.local"];
  const answer = (name: string) =>
    name.endsWith(".")
      ? (records[name] ?? [])
      : (search.map((d) => records[`${name}.${d}.`]).find(Boolean) ?? []);
  const query = (v6: boolean) => async (name: string) => {
    asked.push(name);
    const found = answer(name).filter((a) => a.includes(":") === v6);
    if (found.length === 0) throw new Error("ENOTFOUND");
    return found;
  };
  return { queries: { resolve4: query(false), resolve6: query(true) }, asked };
}

describe("upstream name resolution (KOBE-1100)", () => {
  it("refuses a short name that only search domains would complete", async () => {
    const { queries } = podDns();
    await expect(upstreamResolver(queries)("kaiju-postgres-rw")).rejects.toThrow();
  });

  it("refuses a partial name that resolves only through a search domain", async () => {
    const { queries } = podDns();
    await expect(upstreamResolver(queries)("kaiju-postgres-rw.kaiju")).rejects.toThrow();
  });

  it("resolves a public name as an absolute name, with families", async () => {
    const { queries, asked } = podDns();
    await expect(upstreamResolver(queries)("mcp.example.com")).resolves.toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1::1", family: 6 },
    ]);
    expect(new Set(asked)).toEqual(new Set(["mcp.example.com."]));
  });
});
