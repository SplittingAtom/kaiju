import { describe, expect, it } from "vitest";
import { DEFAULT_ALLOWED_PORTS, resolveConnectorHost } from "../connectors/url-policy.js";
import type { ServerDepsOptions } from "../deps-options.js";
import { createConnectorNet } from "./connectors.js";

const base = {} as ServerDepsOptions;

// KOBE-1109: moved out of createServerDeps unchanged.
describe("createConnectorNet", () => {
  it("defaults to HTTPS-only on the default ports with no internal ranges", () => {
    const { connectorUrlPolicy, gitHostNet } = createConnectorNet(base);
    expect(connectorUrlPolicy).toEqual({
      allowHttp: false,
      allowedPorts: DEFAULT_ALLOWED_PORTS,
      allowedInternalCidrs: [],
      deniedCidrs: [],
      resolve: resolveConnectorHost,
    });
    expect(gitHostNet).toEqual({ policy: connectorUrlPolicy });
  });

  it("applies connector overrides and shares the policy with the git host net", () => {
    const request = (() => {}) as never;
    const wire = (() => {}) as never;
    const { connectorUrlPolicy, gitHostNet } = createConnectorNet({
      ...base,
      connectors: { allowHttp: true, allowedInternalCidrs: ["10.0.0.0/8"] },
      gitHostRequest: request,
      gitWireSend: wire,
    });
    expect(connectorUrlPolicy.allowHttp).toBe(true);
    expect(connectorUrlPolicy.allowedInternalCidrs).toEqual(["10.0.0.0/8"]);
    expect(gitHostNet.policy).toBe(connectorUrlPolicy);
    expect(gitHostNet.request).toBe(request);
    expect(gitHostNet.wire).toBe(wire);
  });
});
