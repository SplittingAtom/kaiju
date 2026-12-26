import { type CatalogDetail } from "../../build.js";
import { membersDetails } from "./members.js";
import { appsDetails } from "./apps.js";
import { auditDetails } from "./audit.js";
import { budgetsDetails } from "./budgets.js";
import { connectorsDetails } from "./connectors.js";
import { egressDetails } from "./egress.js";

export const teamDetails: Readonly<Record<string, CatalogDetail>> = {
  ...membersDetails,
  ...appsDetails,
  ...auditDetails,
  ...budgetsDetails,
  ...connectorsDetails,
  ...egressDetails,
};
