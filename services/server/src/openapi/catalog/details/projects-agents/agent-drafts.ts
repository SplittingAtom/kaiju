import { type CatalogDetail } from "../../build.js";
import { agentDraftDetails } from "./shared.js";

export const agentDraftsDetails: Readonly<Record<string, CatalogDetail>> = {
  ...agentDraftDetails("/v1/agents", true),
};
