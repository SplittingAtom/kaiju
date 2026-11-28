import { SITE_ATTENTION_KINDS, TEAM_ATTENTION_KINDS } from "../../../admin-attention/queues.js";
import { untyped, type CatalogDetail } from "../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str } from "../json.js";

// KOBE-850 (AO-1): the console homes' "Needs your attention" queues.

const queues = (name: string, kinds: readonly string[]) =>
  untyped(
    name,
    obj({
      queues: arr(
        obj({
          kind: oneOfStrings(...kinds),
          category: oneOfStrings("approval", "attention"),
          count: nullable(int),
          oldestAt: nullable(dateTime),
          href: nullable(str),
          "error?": bool,
        }),
      ),
    }),
  );

const DESCRIPTION =
  "One entry per queue the caller may act on (a queue they may not act on is left out, an empty " +
  "one has count 0); `oldestAt` is when the oldest item started waiting, `href` the console " +
  "page that handles it (null when no page shows the detail). A queue whose count failed has " +
  "`count: null` and `error: true`; the others still count. Answers are cached for 15 s.";

export const teamAttentionDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/attention": {
    response: queues("TeamAttention", TEAM_ATTENTION_KINDS),
    responseDescription: DESCRIPTION,
  },
};

export const siteAttentionDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/attention": {
    response: queues("SiteAttention", SITE_ATTENTION_KINDS),
    responseDescription: DESCRIPTION,
  },
};
