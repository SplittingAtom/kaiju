import type { SystemCheckDef } from "../../checks.js";
import { auditChainCheck } from "./audit-chain.js";
import { backupAgeCheck, pgReplicationCheck } from "./cnpg.js";
import { migrationsCheck, pgConnectionsCheck, pgLongTxCheck, pgSizeCheck } from "./postgres.js";

/** The Database card's checks of SH-3 (KOBE-930), in display order after `postgres`. */
export const DATA_CHECKS: readonly SystemCheckDef[] = [
  pgConnectionsCheck,
  pgSizeCheck,
  pgLongTxCheck,
  migrationsCheck,
  pgReplicationCheck,
  backupAgeCheck,
  auditChainCheck,
];
