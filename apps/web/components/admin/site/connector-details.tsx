"use client";

import { PencilIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  AUTH_LABELS,
  CREDENTIAL_LABELS,
  listConnectorTemplates,
  listConnectorTeams,
  listConnectorToolsAndExcluded,
  type Connector,
  type ConnectorTeamUse,
  type ReprobeOutcome,
  type TemplateReview,
} from "../../../lib/admin/api/site/connectors";
import {
  listConnectorSkills,
  skillStateText,
  type ConnectorSkill,
} from "../../../lib/admin/api/site/connector-skills";
import type { OauthReturn } from "../../../lib/connectors/oauth-return";
import { EXPOSURE_LABELS } from "../../../lib/admin/api/team/connectors";
import { Badge, Button, Section } from "../../ui/console";
import { DateTime, ResourceView } from "../parts";
import { useResource } from "../use-resource";
import { ConnectorDetailTools, ExcludedTools } from "./connector-detail-tools";
import { OauthConnectSection } from "./connector-oauth-connect";
import { ConnectorPromptsSection } from "./connector-prompt-review";
import { ConnectorResourcesSection } from "./connector-resources";
import { RefreshSkipped } from "./connector-refresh-skipped";

/**
 * A connector's details in the Site connector registry (KOBE-641), opened from its name in the
 * list's side panel (KOBE-997, LP-5): what it is, which teams enabled it and how, its MCP Apps
 * templates, its prompts (KOBE-988: reviewed here), its resources (KOBE-1122: the switch that lets
 * agents read them) and every pinned tool, with Edit to switch the panel to the connector's form.
 * Read-only otherwise, except for an OAuth connector's "Your account" (KOBE-835: connect the
 * admin's own account, then Re-probe); the other actions (Review, Active, Site key) stay in the
 * registry row. Never shows a credential: for a site-wide key only whether it is set, not even
 * its hint.
 */
const PLACEMENT_LABELS: Readonly<Record<string, string>> = {
  chat: "Chat card",
  artifacts: "Canvas",
  rail: "Workspace Rail",
};

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <>
      <dt className="text-console-muted">{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </>
  );
}

function siteKeyState(c: Connector): string {
  if (c.siteKeyHint === null) return "not set";
  return c.siteKeyStale ? "re-enter it (the server URL changed)" : "set";
}

/** The MCP protocol its server was last seen speaking (KOBE-1012). */
function protocolText(c: Connector): string {
  if (!c.protocolVersion) return "Not recorded yet";
  return c.protocolEra === "legacy"
    ? `MCP ${c.protocolVersion} (2025 era)`
    : `MCP ${c.protocolVersion}`;
}

function About({ connector: c }: { readonly connector: Connector }) {
  return (
    <Section level={3} title={`About ${c.name}`} className="mt-3">
      <dl className="m-0 grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1 text-sm">
        <Row label="Server URL">
          <code className="break-all">{c.url}</code>
        </Row>
        <Row label="Authentication">{AUTH_LABELS[c.authKind]}</Row>
        {c.authKind === "api_key" ? (
          <Row label="Whose key">
            {CREDENTIAL_LABELS[c.credentialSource]}
            {c.credentialSource === "site" ? ` (${siteKeyState(c)})` : null}
          </Row>
        ) : null}
        <Row label="Status">
          <Badge tone={c.status === "active" ? "running" : "neutral"}>
            {c.status === "active" ? "Active" : "Disabled"}
          </Badge>
        </Row>
        <Row label="Last checked">
          {c.refreshedAt ? <DateTime value={c.refreshedAt} /> : "Never"}
          <RefreshSkipped connector={c} />
        </Row>
        <Row label="Protocol">{protocolText(c)}</Row>
        <Row label="Tools">
          {c.toolCount}
          {c.driftedCount > 0 ? `, ${c.driftedCount} awaiting approval` : ""}
        </Row>
        <Row label="Skills">
          {c.skillsCount ?? 0}
          {(c.skillsWaitingCount ?? 0) > 0 ? `, ${c.skillsWaitingCount} waiting for review` : ""}
        </Row>
        {c.resourceTemplatesCount !== undefined ? (
          <Row label="Resource templates">
            {c.resourceTemplatesCount}
            {(c.resourceTemplatesWaitingCount ?? 0) > 0
              ? `, ${c.resourceTemplatesWaitingCount} awaiting approval`
              : ""}
          </Row>
        ) : null}
        <Row label="App templates">
          {c.templatesCount ?? 0}
          {(c.templatesDriftedCount ?? 0) > 0
            ? `, ${c.templatesDriftedCount} awaiting approval`
            : ""}
        </Row>
      </dl>
    </Section>
  );
}

function exposureText(t: ConnectorTeamUse): string {
  const label = EXPOSURE_LABELS[t.exposure];
  return t.exposure === "custom" ? `${label} (${t.enabledTools})` : label;
}

function Teams({ teams }: { readonly teams: readonly ConnectorTeamUse[] }) {
  if (teams.length === 0) return <p className="m-0 text-sm">No team has enabled it.</p>;
  return (
    <ul className="m-0 grid list-none gap-1 p-0 text-sm">
      {teams.map((t) => (
        <li key={t.id} aria-label={t.name} className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{t.name}</span>
          <Badge>{exposureText(t)}</Badge>
        </li>
      ))}
    </ul>
  );
}

function Templates({ templates }: { readonly templates: readonly TemplateReview[] }) {
  if (templates.length === 0) return <p className="m-0 text-sm">This connector has no apps.</p>;
  return (
    <ul className="m-0 grid list-none gap-1 p-0 text-sm">
      {templates.map((t) => (
        <li key={t.uri} aria-label={t.uri} className="flex flex-wrap items-center gap-2">
          <code className="break-all">{t.uri}</code>
          {t.status === "pinned" ? (
            <>
              <Badge tone="done">Approved</Badge>
              <span className="text-console-muted">
                Opens in: {PLACEMENT_LABELS[t.placement ?? "chat"] ?? t.placement}
              </span>
            </>
          ) : (
            <Badge tone="attention">Awaiting review</Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A connector's skills and their states (KOBE-1018, spec §9); reviewed from the row's Review. */
function Skills({ skills }: { readonly skills: readonly ConnectorSkill[] }) {
  if (skills.length === 0) return <p className="m-0 text-sm">This connector ships no skills.</p>;
  return (
    <ul className="m-0 grid list-none gap-1 p-0 text-sm">
      {skills.map((s) => (
        <li key={s.id} aria-label={s.displayName} className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{s.displayName}</span>
          <Badge tone={s.waiting ? "attention" : s.state === "approved" ? "done" : "neutral"}>
            {skillStateText(s)}
          </Badge>
          {s.approved ? (
            <span className="text-console-muted">
              Catalog: <code>{s.approved.kaijuName}</code>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function ConnectorDetails({
  connector: c,
  onEdit,
  returned = null,
  onReprobed = () => undefined,
}: {
  readonly connector: Connector;
  /** Switches the panel to the connector's form. */
  readonly onEdit: (trigger: HTMLElement) => void;
  /** The admin's OAuth sign-in result for this connector, when they just came back (KOBE-835). */
  readonly returned?: OauthReturn | null;
  readonly onReprobed?: (connector: Connector, outcome: ReprobeOutcome) => void;
}) {
  const tools = useResource(() => listConnectorToolsAndExcluded(c.id)).state;
  const excluded = tools.status === "ready" ? tools.data.excluded : [];
  const templates = useResource(() => listConnectorTemplates(c.id)).state;
  const teams = useResource(() => listConnectorTeams(c.id)).state;
  const skills = useResource(() => listConnectorSkills(c.id)).state;
  const loadedTemplates = templates.status === "ready" ? templates.data : null;

  return (
    <>
      <div>
        <Button size="sm" onClick={(e) => onEdit(e.currentTarget)}>
          <PencilIcon aria-hidden />
          Edit<span className="sr-only"> {c.name}</span>
        </Button>
      </div>
      <About connector={c} />
      {c.authKind === "oauth" ? (
        <OauthConnectSection
          connector={c}
          teams={teams.status === "ready" ? teams.data : null}
          returned={returned}
          onReprobed={onReprobed}
        />
      ) : null}
      <Section level={3} title={`Teams using ${c.name}`} className="mt-4">
        <ResourceView state={teams} label="teams">
          {(list) => <Teams teams={list} />}
        </ResourceView>
      </Section>
      <Section level={3} title={`App templates of ${c.name}`} className="mt-4">
        <ResourceView state={templates} label="app templates">
          {(list) => <Templates templates={list} />}
        </ResourceView>
      </Section>
      <ConnectorPromptsSection connectorId={c.id} connectorName={c.name} />
      <ConnectorResourcesSection connectorId={c.id} connectorName={c.name} />
      {(c.skillsCount ?? 0) > 0 ? (
        <Section level={3} title={`Skills of ${c.name}`} className="mt-4">
          <ResourceView state={skills} label="skills">
            {(list) => <Skills skills={list} />}
          </ResourceView>
        </Section>
      ) : null}
      <Section level={3} title={`Tools of ${c.name}`} className="mt-4">
        <ResourceView state={tools} label="tools">
          {(list) => (
            <ConnectorDetailTools
              connectorName={c.name}
              tools={list.tools}
              templates={loadedTemplates}
            />
          )}
        </ResourceView>
      </Section>
      {excluded.length > 0 ? (
        <Section level={3} title={`Tools left out of ${c.name}`} className="mt-4">
          <ExcludedTools excluded={excluded} />
        </Section>
      ) : null}
    </>
  );
}
