"use client";

import { useRef, useState } from "react";
import {
  getConnectorResources,
  isChangedTemplate,
  isWaitingTemplate,
  resourcesSeenText,
  reviewResourceTemplate,
  setConnectorResources,
  shownDefinition,
  type ConnectorResources,
  type ResourceTemplateDefinition,
  type ResourceTemplateReview,
} from "../../../lib/admin/api/site/connector-resources";
import { Badge, Button, Card, Section, SidePanel, Switch } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource, type Mutation } from "../use-resource";
import { SourceDiff } from "./source-diff";

/**
 * A connector's resources on the Site console (KOBE-1122, RS-4; spec connector-resources §4.1):
 * in its details the switch that lets agents read them (CR-1, off by default) with what the last
 * check saw, and in its Review panel the resource templates, each approved or turned off by the
 * hash of the definition shown (CR-2); a changed approval has View diff (KOBE-1042 SourceDiff).
 * Listed resources are data, often per member: counted, never pinned or shown.
 */

const SKIPPED: Readonly<Record<string, string>> = {
  auth_required: "The server asked for credentials, so its resources were not checked.",
  proxy_outdated: "The MCP proxy is older than this server: resources were not checked.",
  proxy_unavailable: "The MCP proxy could not be reached: resources were not checked.",
};

const skippedText = (reason: string) =>
  SKIPPED[reason] ?? `Resources were not checked last time (${reason}).`;

function templatesText(r: ConnectorResources): string {
  const waiting = r.templates.filter(isWaitingTemplate).length;
  return `${r.templates.length}${waiting > 0 ? `, ${waiting} awaiting review` : ""}`;
}

/** The Resources section of a connector's details: what the last check saw, and the switch. */
export function ConnectorResourcesSection({
  connectorId,
  connectorName,
}: {
  readonly connectorId: string;
  readonly connectorName: string;
}) {
  const { state, reload } = useResource(() => getConnectorResources(connectorId));
  const mutation = useMutation();

  async function change(enabled: boolean) {
    const done = await mutation.run(
      () => setConnectorResources(connectorId, enabled),
      () =>
        enabled
          ? `Agents can now read the resources of ${connectorName} in Workspaces that use it.`
          : `Agents no longer read the resources of ${connectorName}.`,
    );
    if (done) reload();
  }

  return (
    <Section level={3} title={`Resources of ${connectorName}`} className="mt-4">
      <p className="m-0 mb-2 text-sm text-console-muted">
        Resources are documents, schemas and files the server publishes. Agents only read them, with
        each member&apos;s own access; Kaiju keeps no copy. Approve its resource templates in
        Review.
      </p>
      <ResourceView state={state} label="resources">
        {(r) => (
          <>
            <dl className="m-0 grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-console-muted">Last check</dt>
              <dd className="m-0">{resourcesSeenText(r)}</dd>
              <dt className="text-console-muted">Templates</dt>
              <dd className="m-0">{templatesText(r)}</dd>
            </dl>
            {r.skipped ? <p className="m-0 mt-2 text-sm">{skippedText(r.skipped)}</p> : null}
            <div className="mt-3">
              <Switch
                label="Let agents read its resources"
                hint="Off by default. Workspace admins can still turn it off for their Workspace."
                checked={r.enabled}
                disabled={mutation.pending}
                onCheckedChange={(next) => void change(next)}
              />
            </div>
            <MutationStatus error={mutation.error} notice={mutation.notice} />
          </>
        )}
      </ResourceView>
    </Section>
  );
}

function stateBadge(t: ResourceTemplateReview): {
  label: string;
  tone: "done" | "attention" | "neutral";
} {
  if (t.state === "approved") return { label: "Approved", tone: "done" };
  if (t.state === "pending") return { label: "New, awaiting review", tone: "attention" };
  if (isChangedTemplate(t)) return { label: "Changed, awaiting review", tone: "attention" };
  return { label: "Turned off", tone: "neutral" };
}

function Definition({ d }: { readonly d: ResourceTemplateDefinition }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-2 text-sm">
      <dt className="text-console-muted">Name</dt>
      <dd className="m-0 break-words">{d.title ? `${d.title} (${d.name})` : d.name}</dd>
      <dt className="text-console-muted">Type</dt>
      <dd className="m-0">{d.mimeType ?? "not given"}</dd>
      <dt className="text-console-muted">Description</dt>
      <dd className="m-0 break-words whitespace-pre-wrap">{d.description ?? "(none)"}</dd>
    </dl>
  );
}

function TemplateCard({
  t,
  busy,
  onReview,
  onViewDiff,
}: {
  readonly t: ResourceTemplateReview;
  readonly busy: boolean;
  readonly onReview: (t: ResourceTemplateReview, decision: "approve" | "disable") => void;
  readonly onViewDiff: (t: ResourceTemplateReview, button: HTMLButtonElement) => void;
}) {
  const badge = stateBadge(t);
  const shown = shownDefinition(t).definition;
  const uri = t.uriTemplate;
  return (
    <Card role="article" aria-label={uri}>
      <h4 className="m-0 mb-2 flex flex-wrap items-center gap-2 text-base font-semibold">
        <code className="break-all">{uri}</code>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </h4>
      {shown ? <Definition d={shown} /> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {t.state === "approved" ? null : (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => onReview(t, "approve")}
          >
            Approve<span className="sr-only"> {uri}</span>
          </Button>
        )}
        {t.state === "disabled" && !isChangedTemplate(t) ? null : (
          <Button size="sm" disabled={busy} onClick={() => onReview(t, "disable")}>
            Turn off<span className="sr-only"> {uri}</span>
          </Button>
        )}
        {isChangedTemplate(t) ? (
          <Button
            size="sm"
            aria-label={`View diff ${uri}`}
            onClick={(e) => onViewDiff(t, e.currentTarget)}
          >
            View diff
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

/** Waiting templates first (changed, then new), then the rest, each group by URI template. */
function ordered(list: readonly ResourceTemplateReview[]): ResourceTemplateReview[] {
  const rank = (t: ResourceTemplateReview) =>
    isChangedTemplate(t) ? 0 : t.state === "pending" ? 1 : t.state === "approved" ? 2 : 3;
  return [...list].sort((a, b) => rank(a) - rank(b) || a.uriTemplate.localeCompare(b.uriTemplate));
}

/**
 * Resource templates in a connector's Review panel. New ones are offered to no agent until
 * approved; a changed approval is held until approved again. Hidden while loading and when the
 * connector lists none.
 */
export function ResourceTemplatesReviewSection({
  connectorId,
  mutation,
  onChanged,
}: {
  readonly connectorId: string;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const { state, reload } = useResource(() => getConnectorResources(connectorId));
  const [viewing, setViewing] = useState<ResourceTemplateReview | null>(null);
  const diffButton = useRef<HTMLButtonElement | null>(null);

  async function review(t: ResourceTemplateReview, decision: "approve" | "disable") {
    const { hash } = shownDefinition(t);
    const done = await mutation.run(
      () => reviewResourceTemplate(connectorId, { templateId: t.id, hash, decision }),
      () =>
        decision === "approve" ? `Approved ${t.uriTemplate}.` : `Turned off ${t.uriTemplate}.`,
    );
    reload();
    if (done) onChanged();
  }

  if (state.status === "loading") return null;
  if (state.status === "ready" && state.data.templates.length === 0) return null;

  return (
    <Section level={3} title="Resource templates" className="mt-6">
      <p className="m-0 mb-3 text-sm text-console-muted">
        Agents can list a resource template only after you approve it. A template that changed since
        you approved it is held until you approve it again. Turned off, agents cannot list it.
      </p>
      <ResourceView state={state} label="resource templates">
        {(r) => (
          <div className="flex flex-col gap-3">
            {ordered(r.templates).map((t) => (
              <TemplateCard
                key={t.id}
                t={t}
                busy={mutation.pending}
                onReview={(x, d) => void review(x, d)}
                onViewDiff={(x, button) => {
                  diffButton.current = button;
                  setViewing(x);
                }}
              />
            ))}
          </div>
        )}
      </ResourceView>
      <SidePanel
        open={viewing !== null}
        onOpenChange={(open) => {
          if (!open) setViewing(null);
        }}
        title={viewing ? `Changes to ${viewing.uriTemplate}` : ""}
        returnFocus={() => diffButton.current}
      >
        {viewing?.proposed && viewing.definitionText !== null ? (
          <>
            <p className="m-0 text-sm text-console-muted">
              Removed lines (-) are the approved definition, added lines (+) what the server offers
              now.
            </p>
            <SourceDiff
              uri={viewing.uriTemplate}
              approved={viewing.definitionText}
              live={viewing.proposed.definitionText}
            />
            <div className="mt-3 flex gap-2">
              {(["approve", "disable"] as const).map((decision) => (
                <Button
                  key={decision}
                  variant={decision === "approve" ? "primary" : "secondary"}
                  disabled={mutation.pending}
                  onClick={() => {
                    const t = viewing;
                    setViewing(null);
                    void review(t, decision);
                  }}
                >
                  {decision === "approve" ? "Approve" : "Turn off"}
                  <span className="sr-only"> {viewing.uriTemplate}</span>
                </Button>
              ))}
            </div>
          </>
        ) : null}
      </SidePanel>
    </Section>
  );
}
