import type { SystemCheckDef } from "../../checks.js";
import {
  clockSkewCheck,
  metricsScrapeCheck,
  nodeDiskCheck,
  workspaceVolumesCheck,
} from "./prometheus-checks.js";
import {
  longhornCheck,
  objectStoreCheck,
  sandboxEvictionsCheck,
  volumeLossCheck,
} from "./volumes.js";

/** SH-2's storage checks (KOBE-929, spec §4.2), and the Prometheus rows of §4.4 and §4.5. */
export const STORAGE_CHECKS: readonly SystemCheckDef[] = [
  nodeDiskCheck,
  workspaceVolumesCheck,
  volumeLossCheck,
  longhornCheck,
  objectStoreCheck,
  sandboxEvictionsCheck,
  metricsScrapeCheck,
  clockSkewCheck,
];
