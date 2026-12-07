import { describe, expect, it } from "vitest";
import {
  checkCollectorEndpoint,
  collectorAddressAllowed,
  collectorLookup,
  parseCollectorEgress,
} from "./collector-egress.js";

const LIST = [
  { cidr: "192.168.1.0/24", ports: [4318] },
  { cidr: "203.0.113.10/32", ports: [443] },
];
const resolver =
  (table: Record<string, readonly string[]>) =>
  (host: string): Promise<readonly string[]> => {
    const found = table[host];
    return found ? Promise.resolve(found) : Promise.reject(new Error("ENOTFOUND"));
  };

describe("parseCollectorEgress (KOBE-643)", () => {
  it("reads the chart's JSON list; empty or unset is no destination", () => {
    expect(parseCollectorEgress(undefined)).toEqual([]);
    expect(parseCollectorEgress("")).toEqual([]);
    expect(parseCollectorEgress(JSON.stringify(LIST))).toEqual(LIST);
  });

  it("fails fast on a bad entry", () => {
    expect(() => parseCollectorEgress("nope")).toThrow(/KAIJU_OTEL_ALLOWED_EGRESS/);
    expect(() => parseCollectorEgress('[{"cidr":"10.0.0.1","ports":[443]}]')).toThrow(
      /KAIJU_OTEL_ALLOWED_EGRESS/,
    );
    expect(() => parseCollectorEgress('[{"cidr":"10.0.0.0/33","ports":[443]}]')).toThrow(
      /KAIJU_OTEL_ALLOWED_EGRESS/,
    );
    expect(() => parseCollectorEgress('[{"cidr":"10.0.0.0/8","ports":[]}]')).toThrow(
      /KAIJU_OTEL_ALLOWED_EGRESS/,
    );
  });
});

describe("collectorAddressAllowed", () => {
  it("allows an address inside an entry on one of its ports only", () => {
    expect(collectorAddressAllowed(LIST, "192.168.1.9", 4318)).toBe(true);
    expect(collectorAddressAllowed(LIST, "192.168.1.9", 443)).toBe(false);
    expect(collectorAddressAllowed(LIST, "192.168.2.9", 4318)).toBe(false);
    expect(collectorAddressAllowed(LIST, "203.0.113.10", 443)).toBe(true);
  });

  it("never allows loopback, link-local or metadata, even under 0.0.0.0/0", () => {
    const any = [{ cidr: "0.0.0.0/0", ports: [80] }];
    expect(collectorAddressAllowed(any, "8.8.8.8", 80)).toBe(true);
    expect(collectorAddressAllowed(any, "127.0.0.1", 80)).toBe(false);
    expect(collectorAddressAllowed(any, "169.254.169.254", 80)).toBe(false);
    expect(collectorAddressAllowed(any, "::1", 80)).toBe(false);
  });
});

describe("checkCollectorEndpoint", () => {
  const resolve = resolver({
    "otel.lan": ["192.168.1.20"],
    "mixed.lan": ["192.168.1.20", "10.0.0.5"],
    "cloud.example": ["203.0.113.10"],
  });

  it("accepts an endpoint whose every address and port fall within the list", async () => {
    await expect(checkCollectorEndpoint("http://otel.lan:4318", LIST, resolve)).resolves.toEqual({
      ok: true,
      url: "http://otel.lan:4318",
    });
    await expect(
      checkCollectorEndpoint("https://cloud.example/api/public/otel/", LIST, resolve),
    ).resolves.toEqual({ ok: true, url: "https://cloud.example/api/public/otel" });
  });

  it("refuses with a clear code and a message that never echoes the URL", async () => {
    const cases: [string, string][] = [
      ["not a url", "invalid_url"],
      ["ftp://otel.lan:4318", "invalid_url"],
      ["http://user:pw@otel.lan:4318", "credentials_in_url"],
      ["http://otel.lan:4318/?k=secret", "query_in_url"],
      ["http://otel.lan:4317", "port_not_allowed"],
      ["http://gone.lan:4318", "host_unresolvable"],
      ["http://mixed.lan:4318", "address_not_allowed"],
      ["http://127.0.0.1:4318", "address_not_allowed"],
    ];
    for (const [url, code] of cases) {
      const r = await checkCollectorEndpoint(url, LIST, resolve);
      expect(r.ok ? "ok" : r.code, url).toBe(code);
      if (!r.ok) {
        expect(r.message).not.toContain("secret");
        expect(r.message).not.toContain("pw");
      }
    }
  });

  it("refuses everything when the chart lists no destination", async () => {
    const r = await checkCollectorEndpoint("http://otel.lan:4318", [], resolve);
    expect(r.ok ? "ok" : r.code).toBe("no_allowed_egress");
  });
});

describe("collectorLookup (DNS rebinding)", () => {
  it("hands the socket only a checked address, and refuses a name that now resolves elsewhere", async () => {
    const table: Record<string, string[]> = { "otel.lan": ["192.168.1.20"] };
    const lookup = collectorLookup(LIST, 4318, (h) => Promise.resolve(table[h] ?? []));
    const first = await new Promise<string>((resolve, reject) =>
      lookup("otel.lan", {}, (err, address) => (err ? reject(err) : resolve(address as string))),
    );
    expect(first).toBe("192.168.1.20");
    table["otel.lan"] = ["10.9.9.9"];
    await expect(
      new Promise((resolve, reject) =>
        lookup("otel.lan", {}, (err, address) => (err ? reject(err) : resolve(address))),
      ),
    ).rejects.toThrow(/not allowed/);
  });
});
