import { type CatalogDetail } from "../../build.js";
import { reviewPromotionsDetails } from "./review-promotions.js";
import { skillsDetails } from "./skills.js";

export const teamSkillsDetails: Readonly<Record<string, CatalogDetail>> = {
  ...reviewPromotionsDetails,
  ...skillsDetails,
};
