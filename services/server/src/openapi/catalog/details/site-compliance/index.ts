import { type CatalogDetail } from "../../build.js";
import { auditDetails } from "./audit.js";
import { breakGlassDetails } from "./break-glass.js";
import { legalHoldDetails } from "./legal-hold.js";
import { retentionDetails } from "./retention.js";
export { RENAMED_TOOL_SEGMENTS } from "./audit.js";

export const siteComplianceDetails: Readonly<Record<string, CatalogDetail>> = {
  ...auditDetails,
  ...breakGlassDetails,
  ...legalHoldDetails,
  ...retentionDetails,
};
