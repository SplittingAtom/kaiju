import type { CatalogArea } from "./build.js";
import { peopleAreas } from "./site-people/people.js";
import { complianceAreas } from "./site-people/compliance.js";

/** OpenAPI catalog: Site people and compliance (KOBE-727; routes in `routes/site-*.ts`). */
export const sitePeopleAreas: readonly CatalogArea[] = [...peopleAreas, ...complianceAreas];
