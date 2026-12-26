import { type CatalogDetail } from "../../build.js";
import { itemsDetails } from "./items.js";
import { proposalsDetails } from "./proposals.js";
import { reviewDetails } from "./review.js";
import { suggestionsDetails } from "./suggestions.js";
import { vectorsDetails } from "./vectors.js";
import { siteDetails } from "./site.js";

export const memoryDetails: Readonly<Record<string, CatalogDetail>> = {
  ...itemsDetails,
  ...proposalsDetails,
  ...reviewDetails,
  ...suggestionsDetails,
  ...vectorsDetails,
};

export const siteMemoryDetails: Readonly<Record<string, CatalogDetail>> = {
  ...siteDetails,
};
