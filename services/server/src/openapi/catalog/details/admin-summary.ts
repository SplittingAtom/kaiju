import { SITE_TILE_KINDS, TEAM_TILE_KINDS } from "../../../admin-summary/tiles.js";
import { untyped, type CatalogDetail } from "../build.js";
import { arr, bool, dateTime, nullable, obj, oneOfStrings, str } from "../json.js";

// KOBE-852 (AO-3): the console homes' summary tiles.

const summary = (name: string, kinds: readonly string[]) =>
  untyped(
    name,
    obj({
      tiles: arr(
        obj({
          kind: oneOfStrings(...kinds),
          href: nullable(str),
          "data?": obj({}),
          "error?": bool,
        }),
      ),
      windows: obj({ day: dateTime, week: dateTime }),
      generatedAt: dateTime,
    }),
  );

const DESCRIPTION =
  "One entry per tile the caller's role may open, each with `data` for the last 24 hours " +
  "(`day`) and 7 days (`week`, from `windows`) and `href`, the console page with the detail. " +
  "A tile whose figures failed has `error: true` instead of `data`; the others still load. " +
  "Aggregates only, cached for 60 s; rate limited per user (20 a minute).";

export const teamSummaryDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/summary": {
    response: summary("TeamSummary", TEAM_TILE_KINDS),
    responseDescription: DESCRIPTION,
    errors: ["429"],
  },
};

export const siteSummaryDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/summary": {
    response: summary("SiteSummary", SITE_TILE_KINDS),
    responseDescription:
      DESCRIPTION +
      " `system_health` (Site admins with `site.health.view`) holds the worst status of the " +
      "system checks (green, yellow, red or unknown) and each check with a text label and, when " +
      "it has one, its measured `value`, as the System health runner last recorded them. A check " +
      "for a feature that is not set up has status `not_configured` and its reason as the label; " +
      "it is listed but never counted in the worst status.",
    errors: ["429"],
  },
};
