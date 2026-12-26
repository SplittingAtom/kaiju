import { type CatalogDetail } from "../../build.js";
import { meDetails } from "./me.js";
import { evalDetails } from "./eval.js";
import { skillDetails } from "./skill.js";
import { catalogDetails } from "./catalog.js";
import { draftDetails } from "./draft.js";
import { promotionDetails } from "./promotion.js";

export const skillsDetails: Readonly<Record<string, CatalogDetail>> = {
  ...meDetails,
  ...evalDetails,
  ...skillDetails,
  ...catalogDetails,
  ...draftDetails,
  ...promotionDetails,
};
