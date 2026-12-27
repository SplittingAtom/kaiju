"use client";

import {
  appGrantsRemovedBy,
  approveConnectorTools,
  changedParts,
  changedPartsText,
  grantsClearedText,
  grantsWillGoText,
  listConnectorTools,
  type Connector,
  type ToolDefinition,
  type ToolReview,
} from "../../../lib/admin/api/site/connectors";
import { toolDefinitionText, visibilityText } from "../../../lib/admin/tool-definition-text";
import { Button, Card, Notice, Section, SidePanel } from "../../ui/console";
import { useRef, useState } from "react";
import { ResourceView } from "../parts";
import { ToolFilterField, useToolFilter } from "../tool-filter";
import { useResource, type Mutation } from "../use-resource";
import { TemplateReviewSection } from "./connector-template-review";
import { LinkOriginsSection } from "./connector-link-origins";
import { ElicitationSection } from "./connector-elicitation";
import { ToolExposureSection } from "./connector-tool-exposure";
import { SkillReviewSection } from "./connector-skill-review";
import { ResourceTemplatesReviewSection } from "./connector-resources";
import { SourceDiff } from "./source-diff";

/** Annotations and MCP Apps fields (KOBE-434 review M4): changing them changes what runs. */
function Extras({ def }: { readonly def: ToolDefinition }) {
  const hints = Object.entries(def.annotations ?? {}).filter(([k]) => k !== "title");
  return (
    <dl className="my-1 grid grid-cols-[auto_1fr] gap-x-2 text-sm">
      <dt className="text-console-muted">Hints</dt>
      <dd className="m-0">
        {hints.length === 0 ? "none" : hints.map(([k, v]) => `${k}: ${String(v)}`).join(", ")}
      </dd>
      <dt className="text-console-muted">Visible to</dt>
      <dd className="m-0">{visibilityText(def.ui?.visibility)}</dd>
      <dt className="text-console-muted">Sent as headers</dt>
      <dd className="m-0 break-all">
        {(def.headers ?? []).length === 0
          ? "none"
          : (def.headers ?? []).map((h) => `${h.argument} → ${h.header}`).join(", ")}
      </dd>
      <dt className="text-console-muted">App template</dt>
      <dd className="m-0 break-all">
        {def.ui?.resourceUri === undefined ? "none" : <code>{def.ui.resourceUri}</code>}
      </dd>
    </dl>
  );
}

function Definition({ label, def }: { readonly label: string; readonly def: ToolDefinition }) {
  return (
    <section aria-label={label} className="min-w-0">
      <h4 className="m-0 text-sm font-semibold">{label}</h4>
      <p className="my-1">{def.description === "" ? "(no description)" : def.description}</p>
      <Extras def={def} />
      <pre className="m-0 max-h-64 overflow-auto rounded-md border border-console-border bg-console-panel p-2 text-xs">
        {JSON.stringify(def.inputSchema, null, 2)}
      </pre>
    </section>
  );
}
/**
 * Re-approval of tools whose upstream definition changed or that are new (KOBE-102, D27): they
 * stay disabled for every team until a site admin approves them here, one by one or all.
 */
export function ToolReviewPanel({
  connector,
  mutation,
  onChanged,
  onClose,
}: {
  readonly connector: Connector;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const { state, reload } = useResource(() => listConnectorTools(connector.id));

  async function approve(tools: readonly ToolReview[]) {
    const reviewed = tools.flatMap((t) =>
      t.live ? [{ name: t.name, sha256: t.live.sha256 }] : [],
    );
    const done = await mutation.run(
      () => approveConnectorTools(connector.id, reviewed),
      (r) =>
        `Approved ${r.approved.length} tool${r.approved.length === 1 ? "" : "s"}.${grantsClearedText(r.appGrantsCleared)}`,
    );
    reload();
    if (done) onChanged();
  }

  return (
    <Section
      title={`Tools of ${connector.name}`}
      actions={<Button onClick={onClose}>Close</Button>}
    >
      <ResourceView state={state} label="tools">
        {(tools) => (
          <PendingTools
            connectorName={connector.name}
            pending={tools.filter((t) => t.status === "drifted")}
            mutation={mutation}
            onApprove={(list) => void approve(list)}
          />
        )}
      </ResourceView>
      <TemplateReviewSection connector={connector} mutation={mutation} onChanged={onChanged} />
      {(connector.skillsCount ?? 0) > 0 ? (
        <SkillReviewSection connector={connector} mutation={mutation} onChanged={onChanged} />
      ) : null}
      {(connector.resourceTemplatesCount ?? 0) > 0 ? (
        <ResourceTemplatesReviewSection
          connectorId={connector.id}
          mutation={mutation}
          onChanged={onChanged}
        />
      ) : null}
      <ToolExposureSection connector={connector} />
      <ElicitationSection connector={connector} />
      {/* KOBE-986: the origins also count for pages the connector asks members to open. */}
      <LinkOriginsSection connector={connector} />
    </Section>
  );
}

/**
 * The tools waiting for approval, one card each; from {@link TOOL_FILTER_MIN} on a filter narrows
 * the cards (KOBE-835: a server may list hundreds). "Approve all" approves every waiting tool,
 * shown or not, as before.
 */
function PendingTools({
  connectorName,
  pending,
  mutation,
  onApprove,
}: {
  readonly connectorName: string;
  readonly pending: readonly ToolReview[];
  readonly mutation: Mutation;
  readonly onApprove: (tools: readonly ToolReview[]) => void;
}) {
  const [viewing, setViewing] = useState<string | null>(null);
  const diffButtons = useRef(new Map<string, HTMLElement | null>());
  /** The tool whose panel was opened last: focus goes back to its button after `viewing` clears. */
  const lastViewed = useRef<string | null>(null);
  const viewed = pending.find(
    (t) => t.name === viewing && t.change === "changed" && t.approved && t.live,
  );
  const filter = useToolFilter(pending, (t) => [t.name, t.live?.title, t.live?.description]);
  return (
    <>
      <p className="m-0 mb-3 text-sm text-console-muted">
        Changed and new tools are disabled for every team until you approve them. A tool counts as
        changed when its description, input schema, risk hints, app template or visibility changed.
        Tools the server no longer lists are no longer offered.
      </p>
      {pending.length === 0 ? <p>No tools are waiting for approval.</p> : null}
      <ToolFilterField
        filter={filter}
        total={pending.length}
        label={`Filter tools waiting for approval of ${connectorName}`}
      />
      <div className="flex flex-col gap-3">
        {filter.shown.map((t) => (
          <Card key={t.name} role="article" aria-label={t.name}>
            <h3 className="m-0 mb-2 text-base font-semibold">
              <code>{t.name}</code> {t.change === "added" ? "(new)" : "(changed)"}
            </h3>
            {changedParts(t).length > 0 ? (
              <p className="m-0 mb-2 text-sm">{changedPartsText(changedParts(t))}</p>
            ) : null}
            {appGrantsRemovedBy(t) > 0 ? (
              <Notice tone="warn">
                <p>
                  {grantsWillGoText(appGrantsRemovedBy(t))}: its input schema or annotations
                  changed. Team admins must grant them again.
                </p>
              </Notice>
            ) : null}
            <div className="grid gap-3 md:grid-cols-2">
              {t.approved ? <Definition label="Approved" def={t.approved} /> : null}
              {t.live ? <Definition label="Now" def={t.live} /> : null}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={mutation.pending}
                onClick={() => onApprove([t])}
              >
                Approve<span className="sr-only"> {t.name}</span>
              </Button>
              {t.change === "changed" && t.approved && t.live ? (
                <Button
                  size="sm"
                  ref={(el: HTMLButtonElement | null) => {
                    diffButtons.current.set(t.name, el);
                  }}
                  aria-label={`View diff ${t.name}`}
                  onClick={() => {
                    lastViewed.current = t.name;
                    setViewing(t.name);
                  }}
                >
                  View diff
                </Button>
              ) : null}
            </div>
          </Card>
        ))}
      </div>
      <SidePanel
        open={viewed !== undefined}
        onOpenChange={(open) => {
          if (!open) setViewing(null);
        }}
        title={viewed ? `Changes to ${viewed.name}` : ""}
        description={viewed ? changedPartsText(changedParts(viewed)) : undefined}
        returnFocus={() =>
          lastViewed.current ? (diffButtons.current.get(lastViewed.current) ?? null) : null
        }
      >
        {viewed?.approved && viewed.live ? (
          <>
            <p className="m-0 text-sm text-console-muted">
              Removed lines (-) are the approved definition, added lines (+) what the server offers
              now.
            </p>
            <SourceDiff
              uri={viewed.name}
              approved={toolDefinitionText(viewed.approved)}
              live={toolDefinitionText(viewed.live)}
            />
            <div className="mt-3 flex gap-2">
              <Button
                variant="primary"
                disabled={mutation.pending}
                onClick={() => {
                  onApprove([viewed]);
                  setViewing(null);
                }}
              >
                Approve<span className="sr-only"> {viewed.name}</span>
              </Button>
            </div>
          </>
        ) : null}
      </SidePanel>
      {pending.length > 1 ? (
        <Button
          variant="primary"
          className="mt-3"
          disabled={mutation.pending}
          onClick={() => onApprove(pending)}
        >
          Approve all {pending.length}
        </Button>
      ) : null}
    </>
  );
}
