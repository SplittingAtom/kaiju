"use client";

import type { SsoProvider } from "../../../lib/admin/api/site/sso";
import { Badge, Button } from "../../ui/console";

/**
 * One provider's settings in the side panel (KOBE-997, LP-5), opened from its name: what the row
 * leaves out (client ID, tenant, claims, MFA rule, sign-in limits) and Edit, unless the provider
 * comes from the chart's values.
 */
export function SsoProviderDetails({
  provider: p,
  onEdit,
}: {
  readonly provider: SsoProvider;
  readonly onEdit: () => void;
}) {
  const mfa = [...p.mfaRule.amrAny, ...p.mfaRule.acrAny, ...p.mfaRule.acrsAny];
  return (
    <>
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm [&_dd]:m-0 [&_dt]:font-medium">
        <dt>Kind</dt>
        <dd>{p.kind === "entra" ? "Microsoft Entra ID" : "OpenID Connect"}</dd>
        <dt>Slug</dt>
        <dd>
          <code>{p.slug}</code>
        </dd>
        <dt>Status</dt>
        <dd>{p.enabled ? <Badge tone="done">On</Badge> : <Badge>Off</Badge>}</dd>
        {p.tenantId ? (
          <>
            <dt>Directory (tenant) ID</dt>
            <dd>
              <code className="break-all">{p.tenantId}</code>
            </dd>
          </>
        ) : null}
        <dt>Issuer</dt>
        <dd>
          <code className="break-all">{p.issuer}</code>
        </dd>
        <dt>Client ID</dt>
        <dd>
          <code className="break-all">{p.clientId}</code>
        </dd>
        <dt>Client secret</dt>
        <dd>
          {p.clientSecret === "set" ? <Badge>Set</Badge> : <Badge tone="attention">Missing</Badge>}
        </dd>
        <dt>Redirect URI</dt>
        <dd>
          <code className="break-all">{p.redirectUri}</code>
        </dd>
        <dt>Access from</dt>
        <dd>{p.accessClaim === "roles" ? "App roles" : "Groups"}</dd>
        <dt>MFA accepted</dt>
        <dd>{mfa.length === 0 ? "Not checked" : mfa.join(", ")}</dd>
        <dt>Email domains</dt>
        <dd>{p.allowedEmailDomains.length === 0 ? "Any" : p.allowedEmailDomains.join(", ")}</dd>
        <dt>New accounts</dt>
        <dd>{p.jitProvisioning ? "Created at first sign-in" : "Invited only"}</dd>
        <dt>Session limit</dt>
        <dd>{p.maxSessionHours === null ? "None" : `${p.maxSessionHours} h`}</dd>
        <dt>Linked sign-ins</dt>
        <dd>{p.linkedIdentities}</dd>
        <dt>Managed in</dt>
        <dd>{p.managedBy === "helm" ? "Helm values (read-only here)" : "Site console"}</dd>
      </dl>
      {p.managedBy === "helm" ? null : (
        <div className="mt-4">
          <Button onClick={onEdit}>Edit</Button>
        </div>
      )}
    </>
  );
}
