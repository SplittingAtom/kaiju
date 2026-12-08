import type { SystemCheckDef } from "../checks.js";
import { DATA_CHECKS } from "./data/index.js";
import { SECURITY_CHECKS } from "./security/index.js";
import { SERVICES_CHECKS } from "./services/index.js";

/** SH-3's checks (KOBE-930): Database, Services and Security cards, appended to the registry. */
export const SH3_CHECKS: readonly SystemCheckDef[] = [
  ...DATA_CHECKS,
  ...SERVICES_CHECKS,
  ...SECURITY_CHECKS,
];
