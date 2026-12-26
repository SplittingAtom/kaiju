import type { CatalogArea } from "../build.js";
import { siteComplianceDetails } from "../details/site-compliance/index.js";

const BG = "Site admins (`site.break_glass.request`).";

const BG_APPROVE =
  "Site admins who may approve (`site.break_glass.approve`); a second admin decides.";

const HOLD = "Site admins (`site.legal_hold.manage`); placing and releasing need a second admin.";

const RETENTION = "Site admins (`site.retention.manage`).";

const AUDIT = "Site admins (`site.audit.read`).";

export const complianceAreas: readonly CatalogArea[] = [
  {
    tag: "Site: compliance",
    description:
      "Audit log, break-glass access, legal holds and retention for site admins. Break-glass " +
      "and holds need a second admin to approve.",
    detailed: true,
    details: siteComplianceDetails,
    entries: [
      ["get", "/v1/site/audit", "List audit events across the site", AUDIT],
      ["get", "/v1/site/audit/events/{id}", "Show one audit event (a permalink)", AUDIT],
      [
        "get",
        "/v1/site/audit/export",
        "Download the audit log as CSV or JSONL",
        "Site admins (`site.audit.read`). File download; rate limited.",
      ],
      ["get", "/v1/site/audit/forwarding", "Show audit forwarding health", AUDIT],
      [
        "get",
        "/v1/site/audit/integrity",
        "Verify the audit chain and return its head",
        "Site admins (`site.audit.read`). Rate limited.",
      ],
      ["get", "/v1/site/break-glass", "List break-glass requests", BG],
      [
        "post",
        "/v1/site/break-glass",
        "Request break-glass access to a team's threads",
        "Site admins (`site.break_glass.request`). Answers 201.",
      ],
      ["get", "/v1/site/break-glass/{id}", "Get a break-glass request", BG],
      ["post", "/v1/site/break-glass/{id}/approve", "Approve a break-glass request", BG_APPROVE],
      ["post", "/v1/site/break-glass/{id}/deny", "Deny a break-glass request", BG_APPROVE],
      ["post", "/v1/site/break-glass/{id}/revoke", "Revoke a break-glass grant", BG],
      [
        "get",
        "/v1/site/break-glass/{id}/threads",
        "List threads readable under an active grant",
        "Read-only, only while the grant is active.",
      ],
      [
        "get",
        "/v1/site/break-glass/{id}/threads/{threadId}",
        "Read a thread under an active grant",
        "Read-only, only while the grant is active.",
      ],
      [
        "get",
        "/v1/site/break-glass/{id}/threads/{threadId}/entries",
        "Read a thread's entries under an active grant",
        "Read-only, only while the grant is active.",
      ],
      ["get", "/v1/site/portable-break-glass", "List break-glass requests for portable memory", BG],
      [
        "post",
        "/v1/site/portable-break-glass",
        "Request break-glass access to a person's portable memory",
        "Site admins (`site.break_glass.request`). Answers 201.",
      ],
      [
        "get",
        "/v1/site/portable-break-glass/{id}",
        "Get a portable-memory break-glass request",
        BG,
      ],
      [
        "post",
        "/v1/site/portable-break-glass/{id}/approve",
        "Approve a portable-memory break-glass request",
        BG_APPROVE,
      ],
      [
        "post",
        "/v1/site/portable-break-glass/{id}/deny",
        "Deny a portable-memory break-glass request",
        BG_APPROVE,
      ],
      [
        "get",
        "/v1/site/portable-break-glass/{id}/items",
        "List memory items readable under an active grant",
        "Read-only, only while the grant is active.",
      ],
      [
        "get",
        "/v1/site/portable-break-glass/{id}/items/{itemId}",
        "Read a memory item under an active grant",
        "Read-only, only while the grant is active.",
      ],
      [
        "post",
        "/v1/site/portable-break-glass/{id}/revoke",
        "Revoke a portable-memory break-glass grant",
        BG,
      ],
      ["get", "/v1/site/legal-hold", "List Workspace legal holds", HOLD],
      [
        "post",
        "/v1/site/legal-hold",
        "Request a legal hold on a Workspace",
        "Site admins (`site.legal_hold.manage`). Needs a second admin; answers 201.",
      ],
      ["get", "/v1/site/legal-hold/{id}", "Get a legal hold", HOLD],
      ["post", "/v1/site/legal-hold/{id}/approve", "Approve a legal hold request", HOLD],
      ["post", "/v1/site/legal-hold/{id}/deny", "Deny a legal hold request", HOLD],
      ["post", "/v1/site/legal-hold/{id}/release", "Request release of a legal hold", HOLD],
      ["post", "/v1/site/legal-hold/{id}/release/approve", "Approve release of a legal hold", HOLD],
      ["post", "/v1/site/legal-hold/{id}/release/deny", "Deny release of a legal hold", HOLD],
      ["post", "/v1/site/legal-hold/{id}/release/withdraw", "Withdraw a release request", HOLD],
      ["post", "/v1/site/legal-hold/{id}/withdraw", "Withdraw a legal hold request", HOLD],
      ["get", "/v1/site/site-legal-hold", "List site-wide memory legal holds", HOLD],
      [
        "post",
        "/v1/site/site-legal-hold",
        "Request a legal hold on Site memory",
        "Site admins (`site.legal_hold.manage`). Needs a second admin; answers 201.",
      ],
      ["get", "/v1/site/site-legal-hold/{id}", "Get a site-wide legal hold", HOLD],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/approve",
        "Approve a site-wide legal hold request",
        HOLD,
      ],
      ["post", "/v1/site/site-legal-hold/{id}/deny", "Deny a site-wide legal hold request", HOLD],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/release",
        "Request release of a site-wide hold",
        HOLD,
      ],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/release/approve",
        "Approve release of a site-wide hold",
        HOLD,
      ],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/release/deny",
        "Deny release of a site-wide hold",
        HOLD,
      ],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/release/withdraw",
        "Withdraw a site-wide release request",
        HOLD,
      ],
      ["post", "/v1/site/site-legal-hold/{id}/withdraw", "Withdraw a site-wide hold request", HOLD],
      ["get", "/v1/site/retention", "Read the site's thread retention maximum", RETENTION],
      [
        "put",
        "/v1/site/retention",
        "Set the site's thread retention maximum",
        "Site admins (`site.retention.manage`). Lowering applies after a 7-day grace period; audited.",
      ],
      ["delete", "/v1/site/retention/pending", "Cancel a pending retention change", RETENTION],
    ],
  },
];
