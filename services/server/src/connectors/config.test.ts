import { describe, expect, it } from "vitest";
import { loadConnectorUrlPolicy } from "./config.js";
import { resolveConnectorHost } from "./url-policy.js";

describe("loadConnectorUrlPolicy", () => {
  it("resolves connector hosts as absolute names (KOBE-1100)", () => {
    expect(loadConnectorUrlPolicy({}).resolve).toBe(resolveConnectorHost);
  });

  it("defaults to https on 443 with no internal targets", () => {
    expect(loadConnectorUrlPolicy({})).toMatchObject({
      allowHttp: false,
      allowedPorts: [443],
      allowedInternalCidrs: [],
      deniedCidrs: [],
    });
  });

  it("reads the proxy's variables", () => {
    expect(
      loadConnectorUrlPolicy({
        KAIJU_MCP_ALLOW_INSECURE_HTTP: "true",
        KAIJU_MCP_ALLOWED_PORTS: "443, 8443",
        KAIJU_MCP_ALLOWED_INTERNAL_CIDRS: "10.0.5.0/24,192.168.10.4/30",
        KAIJU_MCP_DENIED_CIDRS: "172.20.0.0/16",
      }),
    ).toMatchObject({
      allowHttp: true,
      allowedPorts: [443, 8443],
      allowedInternalCidrs: ["10.0.5.0/24", "192.168.10.4/30"],
      deniedCidrs: ["172.20.0.0/16"],
    });
  });

  it.each([
    { KAIJU_MCP_ALLOW_INSECURE_HTTP: "yes" },
    { KAIJU_MCP_ALLOWED_PORTS: "0" },
    { KAIJU_MCP_ALLOWED_INTERNAL_CIDRS: "nope" },
    // KOBE-694: never an always-refused range (loopback, link-local, metadata, unspecified).
    { KAIJU_MCP_ALLOWED_INTERNAL_CIDRS: "192.168.10.4/30,0.0.0.0/0" },
    { KAIJU_MCP_ALLOWED_INTERNAL_CIDRS: "169.254.0.0/16" },
    { KAIJU_MCP_ALLOWED_INTERNAL_CIDRS: "127.0.0.0/8" },
  ])("fails fast on %o", (env) => {
    expect(() => loadConnectorUrlPolicy(env)).toThrow(/Invalid configuration/);
  });
});
