import type { CatalogArea } from "../build.js";
import { siteGalleryDetails } from "../details/projects-agents/index.js";

export const siteGalleryAreas: readonly CatalogArea[] = [
  {
    tag: "Site: gallery",
    detailed: true,
    details: siteGalleryDetails,
    description:
      "Gallery agents, edited and published by site admins (`site.gallery.manage`). Not team-scoped.",
    entries: [
      ["get", "/v1/site/gallery/agents", "List gallery agents"],
      ["get", "/v1/site/gallery/agents/{id}", "Read one gallery agent and its repository state"],
      ["put", "/v1/site/gallery/agents/{id}", "Save a gallery agent's draft"],
      [
        "get",
        "/v1/site/gallery/agents/{id}/draft/revisions",
        "List an agent draft's revisions and its held changes",
        "Held changes: member edits waiting for an agent turn to end, and agent widening proposals waiting for Confirm.",
      ],
      [
        "get",
        "/v1/site/gallery/agents/{id}/draft/revisions/{rev}",
        "Read an agent draft as it was at a revision",
      ],
      [
        "post",
        "/v1/site/gallery/agents/{id}/draft/revisions/{rev}/restore",
        "Put back a kept revision of an agent draft",
        "Honors `If-Match`; a stale one answers 409 with the current draft.",
      ],
      [
        "post",
        "/v1/site/gallery/agents/{id}/draft/undo",
        "Undo the newest change of an agent draft",
        "Honors `If-Match`; a stale one answers 409 with the current draft.",
      ],
      [
        "post",
        "/v1/site/gallery/agents/{id}/draft/held/{setting}/confirm",
        "Confirm an agent's pending widening of a setting",
        "Member sessions only; a Dangerous agent needs a team or site admin.",
      ],
      [
        "post",
        "/v1/site/gallery/agents/{id}/draft/held/{setting}/dismiss",
        "Dismiss an agent's pending widening of a setting",
        "Member sessions only.",
      ],
      [
        "get",
        "/v1/site/gallery/agents/{id}/draft/changes",
        "Follow an agent draft's changes",
        "SSE stream.",
      ],
      [
        "get",
        "/v1/site/gallery/agents/{id}/compare",
        "Compare a gallery agent with its repository definition",
      ],
      [
        "post",
        "/v1/site/gallery/agents/{id}/eval",
        "Run the Orbit eval for the current version",
        "Answers 202; needs a `teamId` the caller belongs to.",
      ],
      [
        "get",
        "/v1/site/gallery/agents/{id}/export",
        "Export a gallery agent definition",
        "File download; audited.",
      ],
      [
        "post",
        "/v1/site/gallery/agents/{id}/memory",
        "Change a gallery agent's memory setting by republishing",
      ],
      ["post", "/v1/site/gallery/agents/{id}/publish", "Publish a gallery agent's draft"],
      [
        "get",
        "/v1/site/gallery/agents/{id}/publish-plan",
        "Show where a gallery publish goes and its Orbit check",
      ],
      [
        "post",
        "/v1/site/gallery/agents/{id}/reset",
        "Reset a gallery agent to the repository definition",
        "409 `not_customized` when it already follows it.",
      ],
      [
        "post",
        "/v1/site/gallery/agents/{id}/rollback",
        "Republish an earlier gallery version as the newest",
      ],
      [
        "get",
        "/v1/site/gallery/agents/{id}/skill-updates",
        "List newer skill versions for a gallery agent",
      ],
      ["get", "/v1/site/gallery/agents/{id}/versions", "List a gallery agent's versions"],
      ["get", "/v1/site/gallery/agents/{id}/versions/{version}", "Read one gallery agent version"],
      [
        "get",
        "/v1/site/gallery/agents/builder-options",
        "List the models and connectors the gallery editor offers",
      ],
      ["get", "/v1/site/gallery/agents/scores", "List the gallery agents' Orbit scores"],
      [
        "get",
        "/v1/site/gallery/agents/metrics",
        "Read site-wide 30-day usage per gallery agent",
        "Totals over every Workspace (counts and timestamps only, no Workspace identity); cached for up to a minute.",
      ],
    ],
  },
];
