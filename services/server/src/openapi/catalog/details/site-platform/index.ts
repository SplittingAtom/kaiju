import { type CatalogDetail } from "../../build.js";
import { connectorSkillsDetails } from ".././site-connector-skills.js";
import { connectorsDetails } from "./connectors.js";
import { egressDetails } from "./egress.js";
import { modelsDetails } from "./models.js";
import { policyDetails } from "./policy.js";
import { budgetUsageDetails } from "./budget-usage.js";

export const sitePlatformDetails: Readonly<Record<string, CatalogDetail>> = {
  ...connectorsDetails,
  ...connectorSkillsDetails,
  ...egressDetails,
  ...modelsDetails,
  ...policyDetails,
  ...budgetUsageDetails,
};
