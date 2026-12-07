import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { ALWAYS_DENIED_CIDRS, validateCidrs } from "@kaiju/address-policy";
import { z } from "zod";

/**
 * Where a collector set in the Site console may be (KOBE-643). The chart's
 * `telemetry.allowedEgress` list (CIDRs and ports) renders the NetworkPolicy egress rules of the
 * server and the proxies and reaches every process as `KAIJU_OTEL_ALLOWED_EGRESS`: the server
 * refuses an endpoint outside it, and every exporter connects only to an address inside it (the
 * socket's own lookup checks each resolved address, so a name that re-resolves elsewhere later,
 * DNS rebinding, is refused at connect time too). Loopback, link-local and metadata addresses are
 * never allowed, whatever the list says.
 */
export interface CollectorEgress {
  readonly cidr: string;
  readonly ports: readonly number[];
}

export type Resolve = (host: string) => Promise<readonly string[]>;

const entrySchema = z.strictObject({
  cidr: z.string().regex(/^[0-9a-fA-F:.]+\/\d{1,3}$/),
  ports: z.array(z.number().int().min(1).max(65535)).min(1).max(16),
});
const listSchema = z.array(entrySchema).max(64);

/** Parses `KAIJU_OTEL_ALLOWED_EGRESS` (JSON); empty or unset is no destination. Fails fast. */
export function parseCollectorEgress(raw: string | undefined): CollectorEgress[] {
  if (raw === undefined || raw.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid configuration: KAIJU_OTEL_ALLOWED_EGRESS must be a JSON array");
  }
  const result = listSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(
      "Invalid configuration: KAIJU_OTEL_ALLOWED_EGRESS entries need a CIDR (address/prefix) and 1-16 ports",
    );
  }
  try {
    validateCidrs(result.data.map((e) => e.cidr));
  } catch {
    throw new Error("Invalid configuration: KAIJU_OTEL_ALLOWED_EGRESS has an invalid CIDR");
  }
  return result.data.map((e) => ({ cidr: e.cidr, ports: [...e.ports] }));
}

type Family = "ipv4" | "ipv6";
const familyOf = (address: string): Family => (isIP(address) === 6 ? "ipv6" : "ipv4");

function blockList(cidrs: readonly string[]): BlockList {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address = "", prefix = ""] = cidr.split("/");
    list.addSubnet(address, Number(prefix), familyOf(address));
  }
  return list;
}

const NEVER = {
  ipv4: blockList(ALWAYS_DENIED_CIDRS.filter((c) => isIP(c.split("/")[0] ?? "") === 4)),
  ipv6: blockList(ALWAYS_DENIED_CIDRS.filter((c) => isIP(c.split("/")[0] ?? "") === 6)),
};

/** One address on one port: inside an entry that lists the port, and never an always-denied one. */
export function collectorAddressAllowed(
  entries: readonly CollectorEgress[],
  address: string,
  port: number,
): boolean {
  if (isIP(address) === 0) return false;
  const family = familyOf(address);
  if (NEVER[family].check(address, family)) return false;
  return entries.some((e) => {
    if (!e.ports.includes(port)) return false;
    const base = e.cidr.split("/")[0] ?? "";
    if (familyOf(base) !== family || isIP(base) === 0) return false;
    return blockList([e.cidr]).check(address, family);
  });
}

export const resolveAll: Resolve = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** The port a URL connects to. */
export function endpointPort(url: URL): number {
  if (url.port !== "") return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/**
 * A socket lookup that resolves the host, checks every address against the list and hands the
 * socket only checked addresses (the exporter's agent and the Test connection use it).
 */
export function collectorLookup(
  entries: readonly CollectorEgress[],
  port: number,
  resolve: Resolve = resolveAll,
): LookupFunction {
  return (hostname, options, callback) => {
    const done = (found: readonly string[]) => {
      const usable = found.filter((a) => isIP(a) !== 0);
      if (usable.length === 0 || !usable.every((a) => collectorAddressAllowed(entries, a, port))) {
        callback(new Error("collector address not allowed"), "", 0);
        return;
      }
      if (options.all) {
        (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(
          null,
          usable.map((address) => ({ address, family: isIP(address) })),
        );
        return;
      }
      const first = usable[0] ?? "";
      callback(null, first, isIP(first));
    };
    if (isIP(hostname.replace(/^\[|\]$/g, "")) !== 0) {
      done([hostname.replace(/^\[|\]$/g, "")]);
      return;
    }
    resolve(hostname).then(done, (err: unknown) =>
      callback(err instanceof Error ? err : new Error("lookup failed"), "", 0),
    );
  };
}

export type CollectorEndpointFailure =
  | "invalid_url"
  | "credentials_in_url"
  | "query_in_url"
  | "no_allowed_egress"
  | "port_not_allowed"
  | "host_unresolvable"
  | "address_not_allowed";

export type CollectorEndpointCheck =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly code: CollectorEndpointFailure; readonly message: string };

const RESOLVE_TIMEOUT_MS = 10_000;

const refuse = (code: CollectorEndpointFailure, message: string): CollectorEndpointCheck => ({
  ok: false,
  code,
  message,
});

/** Normalized endpoint: no trailing slash (`/v1/traces` is appended). */
export function normalizeEndpoint(url: URL): string {
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * Checks a collector endpoint against the chart's list: an http(s) URL without credentials or
 * query, its port listed, and every address its host resolves to inside an entry for that port.
 * Messages never echo the URL (a pasted URL may carry a key).
 */
export async function checkCollectorEndpoint(
  raw: string,
  entries: readonly CollectorEgress[],
  resolve: Resolve = resolveAll,
): Promise<CollectorEndpointCheck> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return refuse("invalid_url", "That is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return refuse("invalid_url", "The endpoint must be an http or https URL.");
  }
  if (url.username !== "" || url.password !== "") {
    return refuse(
      "credentials_in_url",
      "Do not put credentials in the URL: put them in the auth headers.",
    );
  }
  if (url.search !== "" || url.hash !== "" || raw.includes("?")) {
    return refuse("query_in_url", "Remove the ?query or #fragment from the endpoint.");
  }
  if (entries.length === 0) {
    return refuse(
      "no_allowed_egress",
      "This install allows no collector destination: an operator must list it in the Helm value telemetry.allowedEgress first.",
    );
  }
  const port = endpointPort(url);
  if (!entries.some((e) => e.ports.includes(port))) {
    return refuse(
      "port_not_allowed",
      `Port ${port} is not in the Helm value telemetry.allowedEgress, so the cluster would block it.`,
    );
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: readonly string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    try {
      addresses = await Promise.race([
        resolve(host),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("dns timeout")), RESOLVE_TIMEOUT_MS).unref();
        }),
      ]);
    } catch {
      return refuse("host_unresolvable", "That host name does not resolve.");
    }
  }
  if (
    addresses.length === 0 ||
    !addresses.every((a) => collectorAddressAllowed(entries, a, port))
  ) {
    return refuse(
      "address_not_allowed",
      "That host resolves to an address outside the Helm value telemetry.allowedEgress (or to a loopback, link-local or metadata address), so the cluster would block it.",
    );
  }
  return { ok: true, url: normalizeEndpoint(url) };
}
