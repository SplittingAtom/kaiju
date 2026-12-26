import type { CatalogArea } from "./build.js";
import { projectsAreas } from "./projects-agents/projects.js";
import { agentsAreas } from "./projects-agents/agents.js";
import { siteGalleryAreas } from "./projects-agents/site-gallery.js";

/** OpenAPI catalog: projects, agents and the site gallery (KOBE-727). */
export const projectsAgentsAreas: readonly CatalogArea[] = [
  ...projectsAreas,
  ...agentsAreas,
  ...siteGalleryAreas,
];
