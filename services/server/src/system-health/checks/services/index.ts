import type { SystemCheckDef } from "../../checks.js";
import { embeddingsCheck, schedulerCheck, workspaceSyncCheck } from "./activity.js";
import { auditForwardingCheck } from "./audit-forwarding.js";
import { mailCheck } from "./mail.js";
import { egressProxyCheck, mcpProxyCheck } from "./proxies.js";
import { connectorsCheck, siteBudgetCheck } from "./site.js";

export { providerDetails, type ProviderCalls } from "./team-scans.js";

/** The Services card's checks of SH-3 (KOBE-930), in display order after SH-1's. */
export const SERVICES_CHECKS: readonly SystemCheckDef[] = [
  siteBudgetCheck,
  connectorsCheck,
  egressProxyCheck,
  mcpProxyCheck,
  embeddingsCheck,
  mailCheck,
  auditForwardingCheck,
  schedulerCheck,
  workspaceSyncCheck,
];
