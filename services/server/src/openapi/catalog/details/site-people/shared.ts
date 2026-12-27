import { TEAM_ROLES } from "@kaiju/db";
import { bool, dateTime, obj, oneOfStrings, str, uuid } from "../../json.js";

export /**
 * Request and response schemas of the "Site: people" catalog area (KOBE-771): teams and their
 * members, users, invitations, site roles and grants, SSO providers, mappings, links and SCIM
 * tokens, site settings, branding files and isolation. Bodies come from the zod schemas the routes
 * validate with; most answers are built by the handlers without a schema (`untyped`, fields read
 * from the handler and the helpers it calls).
 */

const teamRole = oneOfStrings(...TEAM_ROLES);

export const teamSummary = obj({ id: uuid, slug: str, name: str });

export const isolation = {
  oneOf: [
    obj({ state: oneOfStrings("checking"), agentsEnabled: bool, runtimeClassName: str }),
    obj({
      state: oneOfStrings("verified"),
      agentsEnabled: bool,
      runtimeClassName: str,
      handler: str,
      checkedAt: dateTime,
    }),
    obj({
      state: oneOfStrings("missing"),
      agentsEnabled: bool,
      "runtimeClassName?": str,
      message: str,
      checkedAt: dateTime,
      docs: str,
    }),
  ],
};
