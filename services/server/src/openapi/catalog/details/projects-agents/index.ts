import { type CatalogDetail } from "../../build.js";
import { projectsCoreDetails } from "./projects-core.js";
import { scenarioDetails } from "./scenario.js";
import { agentDraftsDetails } from "./agent-drafts.js";
import { agentsCoreDetails } from "./agents-core.js";
import { galleryDetails } from "./gallery.js";

export const projectsDetails: Readonly<Record<string, CatalogDetail>> = {
  ...projectsCoreDetails,
};

export const agentsDetails: Readonly<Record<string, CatalogDetail>> = {
  ...scenarioDetails,
  ...agentDraftsDetails,
  ...agentsCoreDetails,
};

export const siteGalleryDetails: Readonly<Record<string, CatalogDetail>> = {
  ...galleryDetails,
};
