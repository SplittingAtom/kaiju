import { type CatalogDetail } from "../../build.js";
import { teamsDetails } from "./teams.js";
import { usersRolesDetails } from "./users-roles.js";
import { ssoDetails } from "./sso.js";
import { settingsDetails } from "./settings.js";

export const sitePeopleDetails: Readonly<Record<string, CatalogDetail>> = {
  ...teamsDetails,
  ...usersRolesDetails,
  ...ssoDetails,
  ...settingsDetails,
};
