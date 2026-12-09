import type { SystemCheckDef } from "../../checks.js";
import { STORAGE_CHECKS } from "../storage/index.js";
import { isolationCheck, nodeAllocationCheck, nodeImagesCheck } from "./nodes.js";
import { restartsCheck, versionsCheck } from "./release.js";
import { sandboxPodsCheck, sandboxWakesCheck, warmPoolCheck } from "./sandboxes.js";

/** SH-2's compute checks (KOBE-929, spec §4.1), in display order. */
export const COMPUTE_CHECKS: readonly SystemCheckDef[] = [
  nodeAllocationCheck,
  restartsCheck,
  versionsCheck,
  isolationCheck,
  nodeImagesCheck,
  sandboxPodsCheck,
  sandboxWakesCheck,
  warmPoolCheck,
];

/** Everything SH-2 adds to `SYSTEM_CHECKS` (one spread line in `../../checks.ts`). */
export const SH2_CHECKS: readonly SystemCheckDef[] = [...COMPUTE_CHECKS, ...STORAGE_CHECKS];
