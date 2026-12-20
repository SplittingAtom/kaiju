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
import { Button, Card, Notice, Section } from "../../ui/console";
import { ResourceView } from "../parts";
import { ToolFilterField, useToolFilter } from "../tool-filter";
import { useResource, type Mutation } from "../use-resource";
import { TemplateReviewSection } from "./connector-template-review";
import { LinkOriginsSection } from "./connector-link-origins";
import { ElicitationSection } from "./connector-elicitation";
import { SkillReviewSection } from "./connector-skill-review";

/** Who may see the tool (KOBE-435): Pi ("the model"), apps, both or neither. */
function visibilityText(v: readonly string[] | undefined): string {
  if (v === undefined) return "the model and apps (default)";
  const parts = [v.includes("model") ? "the model" : null, v.includes("app") ? "apps" : null];
  const shown = parts.filter((p) => p !== null);
  return shown.length === 0 ? "nobody" : `${shown.join(" and ")} only`;
}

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
            <Button
              size="sm"
              variant="primary"
              className="mt-3"
              disabled={mutation.pending}
              onClick={() => onApprove([t])}
            >
              Approve<span className="sr-only"> {t.name}</span>
            </Button>
          </Card>
        ))}
      </div>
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
