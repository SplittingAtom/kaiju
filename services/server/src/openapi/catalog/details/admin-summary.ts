import { SITE_TILE_KINDS, TEAM_TILE_KINDS } from "../../../admin-summary/tiles.js";
import { untyped, type CatalogDetail } from "../build.js";
import { TREND_RANGES } from "../../../admin-summary/trends.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str } from "../json.js";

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
      range: obj({ days: int, timeZone: str }),
      windows: obj({ day: dateTime, week: dateTime }),
      generatedAt: dateTime,
    }),
  );

const DESCRIPTION =
  "One entry per tile the caller's role may open, each with `data` for the last 24 hours " +
  "(`day`) and 7 days (`week`, from `windows`) and `href`, the console page with the detail. " +
  "A tile whose figures failed has `error: true` instead of `data`; the others still load. " +
  "The numeric tiles (runs, failures, usage, approvals, provider_errors) also have `data.trend`: " +
  "`points`, one `{day, value}` per calendar day of the last `range.days` days in " +
  "`range.timeZone` (today last, days without activity 0; runs, failed runs, spend in USD, " +
  "approvals asked and provider errors), and `previous`, the total of the same number of days " +
  "before them. Aggregates only, cached for 60 s; rate limited per user (20 a minute).";

/** KOBE-978: the sparklines' range and the viewer's time zone. */
const TREND_QUERY = {
  days: {
    type: "string",
    enum: TREND_RANGES.map(String),
    description: "Days in each tile's daily series: 7 (the default) or 30.",
  },
  tz: {
    type: "string",
    description: "IANA time zone the days are counted in (default UTC), e.g. `Europe/London`.",
  },
} as const;

export const teamSummaryDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/summary": {
    query: TREND_QUERY,
    response: summary("TeamSummary", TEAM_TILE_KINDS),
    responseDescription: DESCRIPTION,
    errors: ["400", "429"],
  },
};

export const siteSummaryDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/summary": {
    query: TREND_QUERY,
    response: summary("SiteSummary", SITE_TILE_KINDS),
    responseDescription:
      DESCRIPTION +
      " `system_health` (Site admins with `site.health.view`) holds the worst status of the " +
      "system checks (green, yellow, red or unknown) and each check with a text label and, when " +
      "it has one, its measured `value`, as the System health runner last recorded them. A check " +
      "for a feature that is not set up has status `not_configured` and its reason as the label; " +
      "it is listed but never counted in the worst status.",
    errors: ["400", "429"],
  },
};
