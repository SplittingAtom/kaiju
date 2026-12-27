import type { ServerDepsOptions } from "../deps-options.js";
import {
  DEFAULT_ALLOWED_PORTS,
  resolveConnectorHost,
  type ConnectorUrlPolicy,
} from "../connectors/url-policy.js";
import type { GitHostNet } from "../git-hosts/http.js";

export interface ConnectorNet {
  /** The address policy registered connector URLs must pass (KOBE-100). */
  readonly connectorUrlPolicy: ConnectorUrlPolicy;
  /** One git host net for the connection routes, the egress transport and the git tools (KOBE-762). */
  readonly gitHostNet: GitHostNet;
}

/** Outbound address policy for connectors and git hosts (KOBE-1109: from createServerDeps, unchanged). */
export function createConnectorNet(options: ServerDepsOptions): ConnectorNet {
  const connectorUrlPolicy: ConnectorUrlPolicy = {
    allowHttp: false,
    allowedPorts: DEFAULT_ALLOWED_PORTS,
    allowedInternalCidrs: [],
    deniedCidrs: [],
    resolve: resolveConnectorHost,
    ...options.connectors,
  };
  const gitHostNet: GitHostNet = {
    policy: connectorUrlPolicy,
    ...(options.gitHostRequest ? { request: options.gitHostRequest } : {}),
    ...(options.gitWireSend ? { wire: options.gitWireSend } : {}),
  };
  return { connectorUrlPolicy, gitHostNet };
}
