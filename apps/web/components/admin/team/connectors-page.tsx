"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import {
  EXPOSURE_LABELS,
  disableTeamConnector,
  skillCount,
  listTeamConnectors,
  setTeamConnector,
  takesMemberCredentials,
  type Exposure,
  type TeamConnector,
  type TeamConnectorTool,
} from "../../../lib/admin/api/team/connectors";
import { AUTH_LABELS } from "../../../lib/admin/api/site/connectors";
import {
  Badge,
  Button,
  Checkbox,
  ChoiceGroup,
  EmptyState,
  Notice,
  PageHeader,
  Radio,
  useConfirm,
  eventTrigger,
} from "../../ui/console";
import { useTeamAccess } from "../console-context";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { McpUiBadge, ToolColumns } from "../connector-tools";
import { ToolFilterField, useToolFilter } from "../tool-filter";
import { useMutation, useResource, type Mutation } from "../use-resource";
import { AppGrantChecks } from "./app-grants";
import { KaijuConnectorCard } from "./kaiju-connector-card";
import { MemberSiteSwitch } from "./member-site-switch";
import { ConnectorPromptsSection } from "./connector-prompts-section";
import { listConnectorPrompts, type ConnectorPrompt } from "../../../lib/chat/connector-prompts";
import {
  listTeamConnectorResources,
  type TeamConnectorResources,
} from "../../../lib/admin/api/team/connector-resources";
import { ConnectorResourcesSwitch } from "./connector-resources-switch";

const HINT = "text-sm text-console-muted";

/**
 * Team console: connectors (spec D27; `/v1/team/connectors`, team.connectors.manage). Off by
 * default. A team admin enables a registered connector and chooses what it exposes: read-only
 * tools, all, or a chosen list. Drifted tools wait for a site admin and cannot be chosen. The
 * connector's Site-approved prompts can be offered to members as `/` commands (KOBE-988), and
 * its resources, once a Site admin allows them, can be turned off for the Workspace (KOBE-1122).
 */
export function TeamConnectorsPage() {
  const teamId = useTeamAccess().team.id;
  const { state, reload } = useResource(() => listTeamConnectors(teamId));
  // KOBE-988: the Site-approved prompts of the enabled connectors (none: the section is hidden).
  const prompts = useResource(() => listConnectorPrompts(teamId));
  const approved = prompts.state.status === "ready" ? prompts.state.data.prompts : [];
  // KOBE-1122 (CR-3): each enabled connector's resource switches (an older server: none shown).
  const resources = useResource(() => listTeamConnectorResources(teamId));
  const resourceRows = resources.state.status === "ready" ? resources.state.data : [];
  const mutation = useMutation();

  return (
    <>
      <PageHeader
        title="Connectors"
        description="Connectors are off until you enable them. Enabled connectors offer their tools to the team's agents; each member adds their own API key or sign-in where one is needed, for this Workspace or for all their Workspaces."
      />
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      <div className="mb-4">
        <KaijuConnectorCard />
      </div>
      <ResourceView state={state} label="connectors">
        {(connectors) =>
          connectors.length === 0 ? (
            <EmptyState title="No connectors are registered: ask a site admin to register one." />
          ) : (
            <div className="grid gap-4">
              {connectors.map((c) => (
                <ConnectorCard
                  key={c.id}
                  teamId={teamId}
                  connector={c}
                  prompts={approved.filter((p) => p.connectorId === c.id)}
                  resources={resourceRows.find((r) => r.connectorId === c.id)}
                  mutation={mutation}
                  onChanged={() => {
                    reload();
                    prompts.reload();
                    resources.reload();
                  }}
                />
              ))}
            </div>
          )
        }
      </ResourceView>
    </>
  );
}

/** Ticks that still name a pinned tool Pi can see; drifted and app-only ones are dropped. */
function pinnedTicks(c: TeamConnector): string[] {
  const pinned = new Set(
    c.tools.filter((t) => t.status === "pinned" && t.modelVisible !== false).map((t) => t.piName),
  );
  return c.enabledTools.filter((t) => pinned.has(t));
}

function ConnectorCard({
  teamId,
  connector: c,
  prompts,
  resources,
  mutation,
  onChanged,
}: {
  readonly teamId: string;
  readonly connector: TeamConnector;
  readonly prompts: readonly ConnectorPrompt[];
  readonly resources: TeamConnectorResources | undefined;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const [exposure, setExposure] = useState<Exposure>(c.exposure ?? "read_only");
  const [ticked, setTicked] = useState<readonly string[]>(pinnedTicks(c));
  const blocked = c.status === "disabled" && !c.enabled;
  const [confirm, confirmDialog] = useConfirm();

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => setTeamConnector(teamId, c.id, exposure, ticked),
      () => (c.enabled ? `Saved exposure for ${c.name}.` : `Enabled ${c.name}.`),
    );
    if (done) onChanged();
  }

  async function disable(trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Disable ${c.name} for the team?`,
        description:
          (c.skills ?? 0) > 0
            ? `Its tools stop being offered to agents, and its ${skillCount(c.skills ?? 0)} leave the Workspace (a skill you turned off stays off).`
            : "Its tools stop being offered to agents.",
        confirmLabel: `Disable ${c.name}`,
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => disableTeamConnector(teamId, c.id),
      () => `Disabled ${c.name}.`,
    );
    if (done) onChanged();
  }

  const toggleTick = (piName: string) =>
    setTicked((cur) => (cur.includes(piName) ? cur.filter((t) => t !== piName) : [...cur, piName]));
  // Choose or clear many at once (KOBE-835: long tool lists), e.g. every tool the filter shows.
  const tickMany = (piNames: readonly string[], on: boolean) =>
    setTicked((cur) =>
      on
        ? [...cur, ...piNames.filter((p) => !cur.includes(p))]
        : cur.filter((t) => !piNames.includes(t)),
    );

  return (
    <article
      aria-label={c.name}
      className="box-border rounded-lg border border-console-border bg-console-bg p-4"
    >
      <h2 className="m-0 flex items-center gap-2 text-lg font-semibold">
        {c.iconUrl ? (
          <img src={c.iconUrl} alt="" width={20} height={20} referrerPolicy="no-referrer" />
        ) : null}
        {c.name}
      </h2>
      <p className="m-0 mt-1 flex flex-wrap items-center gap-2">
        <Badge tone={c.enabled ? "running" : "neutral"}>
          {c.enabled ? `Enabled (${EXPOSURE_LABELS[c.exposure ?? "read_only"]})` : "Not enabled"}
        </Badge>
        <span className={HINT}>{AUTH_LABELS[c.authKind]}</span>
      </p>
      {c.status === "disabled" ? (
        <Notice tone="warn">
          <p>
            Disabled by a site admin: its tools are not offered
            {c.enabled ? "" : " and the team cannot enable it"}.
          </p>
        </Notice>
      ) : null}
      {c.enabled && takesMemberCredentials(c) ? (
        <MemberSiteSwitch teamId={teamId} connector={c} mutation={mutation} onChanged={onChanged} />
      ) : null}
      {c.enabled && resources?.siteEnabled === true ? (
        <ConnectorResourcesSwitch
          teamId={teamId}
          connectorName={c.name}
          resources={resources}
          mutation={mutation}
          onChanged={onChanged}
        />
      ) : null}
      {c.enabled ? (
        <ConnectorPromptsSection
          key={prompts.map((p) => `${p.name}:${p.enabled}`).join(",")}
          teamId={teamId}
          connectorId={c.id}
          connectorName={c.name}
          prompts={prompts}
          mutation={mutation}
          onChanged={onChanged}
        />
      ) : null}
      <form onSubmit={save} aria-label={`Exposure of ${c.name}`} className="mt-3">
        {blocked ? null : (
          <ChoiceGroup legend="What the team's agents may use">
            {(Object.keys(EXPOSURE_LABELS) as Exposure[]).map((x) => (
              <Radio
                key={x}
                name={`exposure-${c.id}`}
                label={EXPOSURE_LABELS[x]}
                checked={exposure === x}
                disabled={mutation.pending}
                onChange={() => setExposure(x)}
              />
            ))}
          </ChoiceGroup>
        )}
        <ToolList
          connectorName={c.name}
          tools={c.tools}
          saved={c.enabled ? (c.exposure ?? "read_only") : null}
          exposure={exposure}
          choosing={!blocked && exposure === "custom"}
          ticked={ticked}
          onToggle={toggleTick}
          onTickMany={tickMany}
          disabled={mutation.pending}
          grants={(t) => (
            <AppGrantChecks
              teamId={teamId}
              connector={c}
              tool={t}
              mutation={mutation}
              confirm={confirm}
              onChanged={onChanged}
            />
          )}
        />
        {(c.skills ?? 0) > 0 && !blocked ? (
          <p className={`${HINT} mt-3`}>
            {c.enabled
              ? `Comes with ${skillCount(c.skills ?? 0)} from this connector (Skills, Skills from connectors).`
              : `Also adds ${skillCount(c.skills ?? 0)} from this connector.`}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {blocked ? null : (
            <Button type="submit" variant="primary" disabled={mutation.pending}>
              {c.enabled ? "Save exposure" : "Enable"}
              <span className="sr-only"> {c.name}</span>
            </Button>
          )}
          {c.enabled ? (
            <Button
              variant="danger"
              disabled={mutation.pending}
              onClick={(e) => void disable(eventTrigger(e))}
            >
              Disable<span className="sr-only"> {c.name}</span>
            </Button>
          ) : null}
        </div>
      </form>
      {confirmDialog}
    </article>
  );
}

function ToolList({
  connectorName,
  tools,
  saved,
  exposure,
  choosing,
  ticked,
  onToggle,
  onTickMany,
  disabled,
  grants,
}: {
  readonly connectorName: string;
  /** KOBE-642: a write tool's app grant checkboxes. */
  readonly grants: (t: TeamConnectorTool) => ReactNode;
  readonly tools: readonly TeamConnectorTool[];
  readonly onTickMany: (piNames: readonly string[], on: boolean) => void;
  /** The team's saved exposure; null while the connector is not enabled. */
  readonly saved: Exposure | null;
  /** The exposure as chosen in the form, maybe not saved yet. */
  readonly exposure: Exposure;
  readonly choosing: boolean;
  readonly ticked: readonly string[];
  readonly onToggle: (piName: string) => void;
  readonly disabled: boolean;
}) {
  const filter = useToolFilter(tools, (t) => [t.name, t.title]);
  if (tools.length === 0) return <p className={`m-0 my-2 ${HINT}`}>No tools are approved yet.</p>;
  // Only tools that can be chosen (not waiting for re-approval, not app-only).
  const choosable = filter.shown
    .filter((t) => t.status !== "drifted" && t.modelVisible !== false)
    .map((t) => t.piName);
  const scope = filter.shown.length === tools.length ? "all" : "all shown";
  return (
    <>
      <ToolFilterField
        filter={filter}
        total={tools.length}
        label={`Filter tools of ${connectorName}`}
      />
      {choosing && choosable.length > 1 ? (
        <div className="my-2 flex flex-wrap gap-2">
          <Button size="sm" disabled={disabled} onClick={() => onTickMany(choosable, true)}>
            Choose {scope} ({choosable.length})
          </Button>
          <Button size="sm" disabled={disabled} onClick={() => onTickMany(choosable, false)}>
            Clear {scope}
          </Button>
        </div>
      ) : null}
      <p className={`m-0 my-2 ${HINT}`}>
        A tool that doesn&apos;t declare itself read-only is treated as able to change data, and one
        that doesn&apos;t say otherwise as able to reach outside systems. Read-only exposure offers
        only tools that declare themselves read-only.
      </p>
      <ToolColumns
        connectorName={connectorName}
        tools={filter.shown}
        long={filter.offered}
        isReadOnly={(t) => t.readOnly}
        toolName={(t) => t.name}
        renderTool={(t) => (
          <ToolRow
            tool={t}
            offer={offerOf(t, saved, exposure)}
            choosing={choosing}
            ticked={ticked}
            onToggle={onToggle}
            disabled={disabled}
            grants={grants(t)}
          />
        )}
      />
    </>
  );
}

/**
 * Whether the team's agents get the tool, as the server's `exposedTools` decides: an app-only
 * tool (`_meta.ui.visibility` without "model") never, under any exposure; a Write tool not while
 * the saved exposure is Read-only tools. A Read-only choice not saved yet is said as a "would".
 */
type Offer = "offered" | "app_only" | "not_read_only" | "would_not_read_only";

const OFFER_TEXT: Readonly<Record<Exclude<Offer, "offered">, string>> = {
  app_only: "Not offered (app only)",
  not_read_only: "Not offered to the team (Read-only tools)",
  would_not_read_only: "Would not be offered under Read-only tools",
};

function offerOf(t: TeamConnectorTool, saved: Exposure | null, draft: Exposure): Offer {
  if (t.modelVisible === false) return "app_only";
  if (t.readOnly) return "offered";
  if (saved === "read_only") return "not_read_only";
  return draft === "read_only" ? "would_not_read_only" : "offered";
}

function ToolRow({
  tool: t,
  offer,
  choosing,
  ticked,
  onToggle,
  disabled,
  grants,
}: {
  readonly tool: TeamConnectorTool;
  readonly offer: Offer;
  readonly grants: ReactNode;
  readonly choosing: boolean;
  readonly ticked: readonly string[];
  readonly onToggle: (piName: string) => void;
  readonly disabled: boolean;
}) {
  const drifted = t.status === "drifted";
  const appOnly = offer === "app_only";
  return (
    <>
      {choosing ? (
        <Checkbox
          label={t.name}
          checked={!drifted && !appOnly && ticked.includes(t.piName)}
          disabled={disabled || drifted || appOnly}
          onChange={() => onToggle(t.piName)}
        />
      ) : (
        <code className={offer === "offered" ? undefined : "text-console-muted line-through"}>
          {t.name}
        </code>
      )}
      <McpUiBadge app={t.app} />
      {drifted ? (
        <Badge tone="attention">Unavailable: changed upstream, waiting for a site admin</Badge>
      ) : (
        <>
          <span className={HINT}>{t.openWorld ? "Open-world" : "Closed-world"}</span>
          {offer === "offered" ? null : <Badge>{OFFER_TEXT[offer]}</Badge>}
        </>
      )}
      {grants}
    </>
  );
}
