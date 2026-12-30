"use client";

import { useState, type FormEvent } from "react";
import {
  AUDIT_PII_RETENTION_HOURS,
  KAIJU_LIMITS,
  KAIJU_MCP_MODE_LABELS,
  getSiteSettings,
  putSiteSettings,
  type KaijuMcpMode,
  type SiteSettings,
} from "../../../lib/admin/api/site/settings";
import {
  canChangeWorkspaceDeletionRule,
  canTurnOffRequiredTwoFactor,
} from "../../../lib/admin/rules";
import { RULE_LABELS } from "../../../lib/workspace-deletion";
import {
  Button,
  Checkbox,
  ChoiceGroup,
  Field,
  PageHeader,
  Radio,
  TextInput,
} from "../../ui/console";
import { useSiteAccess } from "../console-context";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { FileVersionsForm } from "./file-versions-form";
import { GitSiteForm } from "./git-site-form";
import { MemorySwitchesSection } from "./memory-switches";
import { SmartStartersSiteForm } from "./smart-starters-site-form";
import { ContextStartersSiteForm } from "./context-starters-site-form";
import { SetupModeForm } from "./setup-mode-form";
import { ElicitationTimeoutForm } from "./elicitation-timeout-form";
import { AgentQuestionWaitForm } from "./agent-question-wait-form";
import { OrbitMinimumForm } from "./orbit-minimum-form";
import { ResourceReadCapForm } from "./resource-read-cap-form";

/**
 * Site settings (`/v1/site/settings`): required two-factor authentication (D7), how long audit
 * events keep the client IP address and user agent (KOBE-17), the Kaiju MCP switch (KOBE-623),
 * Workspace git connections (KOBE-757, KOBE-761), file version history (KOBE-877), who may
 * delete a Workspace (KOBE-791), how long connector input requests wait (KOBE-986), the largest
 * connector resource read (KOBE-1122) and whether Workspaces may turn Smart Starters on (KOBE-896).
 */
export function SettingsPage() {
  const { state, reload } = useResource(getSiteSettings);
  return (
    <>
      <PageHeader title="Settings" />
      <ResourceView state={state} label="settings">
        {(settings) => (
          <>
            <SettingsForm settings={settings} onSaved={reload} />
            <AuditPrivacyForm settings={settings} onSaved={reload} />
            {settings.kaijuMcpMode !== undefined && (
              <KaijuMcpForm mode={settings.kaijuMcpMode} onSaved={reload} />
            )}
            {settings.kaijuReadsPerMinute !== undefined &&
              settings.kaijuWritesPerHour !== undefined && (
                <KaijuLimitsForm
                  reads={settings.kaijuReadsPerMinute}
                  writes={settings.kaijuWritesPerHour}
                  onSaved={reload}
                />
              )}
            {settings.gitConnectionsEnabled !== undefined &&
              settings.gitAllowedHosts !== undefined && (
                <GitSiteForm
                  enabled={settings.gitConnectionsEnabled}
                  hosts={settings.gitAllowedHosts}
                  onSaved={reload}
                />
              )}
            {settings.fileVersionKeepVersions !== undefined &&
              settings.fileVersionKeepDays !== undefined && (
                <FileVersionsForm
                  keepVersions={settings.fileVersionKeepVersions}
                  keepDays={settings.fileVersionKeepDays}
                  onSaved={reload}
                />
              )}
            {settings.mcpElicitationTimeoutMinutes !== undefined && (
              <ElicitationTimeoutForm
                minutes={settings.mcpElicitationTimeoutMinutes}
                onSaved={reload}
              />
            )}
            {settings.agentQuestionWaitMinutes !== undefined && (
              <AgentQuestionWaitForm
                minutes={settings.agentQuestionWaitMinutes}
                onSaved={reload}
              />
            )}
            {settings.mcpResourceReadMaxMib !== undefined &&
              settings.mcpResourceReadCeilingMib !== undefined && (
                <ResourceReadCapForm
                  maxMib={settings.mcpResourceReadMaxMib}
                  ceilingMib={settings.mcpResourceReadCeilingMib}
                  onSaved={reload}
                />
              )}
            {settings.agentsPublishMinOrbitScore !== undefined && (
              <OrbitMinimumForm score={settings.agentsPublishMinOrbitScore} onSaved={reload} />
            )}
            {settings.workspaceDeletionRule !== undefined && (
              <WorkspaceDeletionRuleForm rule={settings.workspaceDeletionRule} onSaved={reload} />
            )}
            {settings.smartStartersAllowed !== undefined && (
              <SmartStartersSiteForm allowed={settings.smartStartersAllowed} onSaved={reload} />
            )}
            {settings.contextStartersAllowed !== undefined && (
              <ContextStartersSiteForm allowed={settings.contextStartersAllowed} onSaved={reload} />
            )}
            {settings.skillsSetupMode !== undefined && (
              <SetupModeForm
                on={settings.skillsSetupMode}
                until={settings.skillsSetupModeUntil ?? null}
                onSaved={reload}
              />
            )}
            <MemorySwitchesSection />
          </>
        )}
      </ResourceView>
    </>
  );
}

function SettingsForm({
  settings,
  onSaved,
}: {
  readonly settings: SiteSettings;
  readonly onSaved: () => void;
}) {
  const access = useSiteAccess();
  const mutation = useMutation();
  const [requireTwoFactor, setRequireTwoFactor] = useState(settings.requireTwoFactor);
  const locked = settings.requireTwoFactor && !canTurnOffRequiredTwoFactor(access.siteRole);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putSiteSettings({ requireTwoFactor }),
      (saved) =>
        saved.requireTwoFactor
          ? "Two-factor authentication is now required. People without it are asked to set it up at their next request."
          : "Two-factor authentication is now optional.",
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Site settings">
      <ChoiceGroup legend="Sign-in" stacked className="my-4">
        <Checkbox
          label="Require two-factor authentication for everyone"
          hint={
            locked
              ? "Only the Owner can turn this off."
              : "Everyone must enrol an authenticator app before they can use Kaiju. Single sign-on counts only when your organization's sign-in proves multi-factor authentication; otherwise it is refused."
          }
          checked={requireTwoFactor}
          disabled={locked}
          onChange={(e) => setRequireTwoFactor(e.target.checked)}
        />
      </ChoiceGroup>
      <Button
        type="submit"
        variant="primary"
        disabled={mutation.pending || requireTwoFactor === settings.requireTwoFactor}
      >
        Save
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}

function AuditPrivacyForm({
  settings,
  onSaved,
}: {
  readonly settings: SiteSettings;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const saved = settings.auditPiiRetentionHours ?? AUDIT_PII_RETENTION_HOURS.default;
  const [hours, setHours] = useState(String(saved));

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putSiteSettings({ auditPiiRetentionHours: Number(hours) }),
      (next) =>
        `Audit events now keep IP addresses and user agents for ${next.auditPiiRetentionHours ?? hours} hours.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Audit log privacy">
      <ChoiceGroup legend="Audit log privacy" stacked className="my-4">
        <Field
          label="Keep IP addresses and user agents for (hours)"
          hint="After this, the client IP address and user agent are erased from audit events. The events themselves are kept, and the audit chain still verifies. Data under a legal hold is kept until the hold is released. 1 to 8760 hours; the default is 12."
        >
          <TextInput
            type="number"
            required
            className="w-28"
            min={AUDIT_PII_RETENTION_HOURS.min}
            max={AUDIT_PII_RETENTION_HOURS.max}
            step={1}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
        </Field>
      </ChoiceGroup>
      <Button
        type="submit"
        variant="primary"
        disabled={mutation.pending || Number(hours) === saved}
      >
        Save retention
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}

const KAIJU_MCP_HINTS: Readonly<Record<KaijuMcpMode, string>> = {
  off: "No Kaiju connector: agents get neither the docs tools nor admin tools. Agents' git tools are not affected: they follow Git connections.",
  docs: "Agents can read the Kaiju user guide. No admin tools in any team.",
  admin:
    "Each team admin may also turn on admin tools for their team. Agents then act as the person in the conversation, within that person's own permissions, and every change asks that person first.",
};

/**
 * The Kaiju MCP switch (`kaijuMcpMode`, KOBE-623, spec kobe-admin-mcp §6, KA5): off, docs only (the
 * default) or docs and admin tools. A team still chooses its own level in Team console ›
 * Connectors; this caps it for the whole site. Audited by the server.
 */
function KaijuMcpForm({
  mode,
  onSaved,
}: {
  readonly mode: KaijuMcpMode;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [choice, setChoice] = useState<KaijuMcpMode>(mode);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putSiteSettings({ kaijuMcpMode: choice }),
      (saved) => `Kaiju connector: ${KAIJU_MCP_MODE_LABELS[saved.kaijuMcpMode ?? choice]}.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Kaiju connector">
      <ChoiceGroup
        legend="Kaiju connector (docs and admin from a conversation)"
        stacked
        className="my-4"
      >
        {(Object.keys(KAIJU_MCP_MODE_LABELS) as KaijuMcpMode[]).map((m) => (
          <Radio
            key={m}
            name="kaiju-mcp-mode"
            label={KAIJU_MCP_MODE_LABELS[m]}
            hint={KAIJU_MCP_HINTS[m]}
            checked={choice === m}
            disabled={mutation.pending}
            onChange={() => setChoice(m)}
          />
        ))}
      </ChoiceGroup>
      <Button type="submit" variant="primary" disabled={mutation.pending || choice === mode}>
        Save Kaiju connector
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}

/**
 * The per-person Kaiju admin limits (KOBE-814): admin reads per minute and writes per hour. Each
 * applies to every person on their next call; no restart. Audited by the server.
 */
function KaijuLimitsForm({
  reads,
  writes,
  onSaved,
}: {
  readonly reads: number;
  readonly writes: number;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [readsText, setReadsText] = useState(String(reads));
  const [writesText, setWritesText] = useState(String(writes));

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () =>
        putSiteSettings({
          kaijuReadsPerMinute: Number(readsText),
          kaijuWritesPerHour: Number(writesText),
        }),
      (saved) =>
        `Kaiju admin limits now ${saved.kaijuReadsPerMinute ?? readsText} reads per minute and ${saved.kaijuWritesPerHour ?? writesText} writes per hour.`,
    );
    if (done) onSaved();
  }

  const bounds = { min: KAIJU_LIMITS.min, max: KAIJU_LIMITS.max, step: 1 } as const;
  return (
    <form onSubmit={onSubmit} aria-label="Kaiju admin limits">
      <ChoiceGroup legend="Kaiju admin limits (per person)" stacked className="my-4">
        <Field
          label="Admin reads per person per minute"
          hint={`How many Kaiju admin reads one person's agents may make a minute. ${KAIJU_LIMITS.min} to ${KAIJU_LIMITS.max}; the default is ${KAIJU_LIMITS.readsDefault}.`}
        >
          <TextInput
            type="number"
            required
            className="w-28"
            {...bounds}
            value={readsText}
            onChange={(e) => setReadsText(e.target.value)}
          />
        </Field>
        <Field
          label="Admin writes per person per hour"
          hint={`How many Kaiju admin changes one person's agents may make an hour. ${KAIJU_LIMITS.min} to ${KAIJU_LIMITS.max}; the default is ${KAIJU_LIMITS.writesDefault}.`}
        >
          <TextInput
            type="number"
            required
            className="w-28"
            {...bounds}
            value={writesText}
            onChange={(e) => setWritesText(e.target.value)}
          />
        </Field>
      </ChoiceGroup>
      <Button
        type="submit"
        variant="primary"
        disabled={
          mutation.pending || (Number(readsText) === reads && Number(writesText) === writes)
        }
      >
        Save Kaiju limits
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}

type DeletionRule = keyof typeof RULE_LABELS;

const RULE_HINTS: Readonly<Record<DeletionRule, string>> = {
  two_admins:
    "A site admin asks to delete a workspace and a second site admin approves. On a site with a single admin, that admin approves their own request and the approval is marked as a self-approval.",
  owner_only:
    "Only the Site owner can ask to delete a workspace and approve it. Site admins can't.",
};

/**
 * Workspace deletion approval (KOBE-788/791, spec delete-workspace §5.2): two site admins (the
 * default) or the Site owner only. Only the Site owner can change it; others see it read-only. A
 * deletion already requested keeps the rule it began under. Any site admin can always cancel.
 * Audited by the server.
 */
function WorkspaceDeletionRuleForm({
  rule,
  onSaved,
}: {
  readonly rule: DeletionRule;
  readonly onSaved: () => void;
}) {
  const access = useSiteAccess();
  const mutation = useMutation();
  const [choice, setChoice] = useState<DeletionRule>(rule);
  const editable = canChangeWorkspaceDeletionRule(access.siteRole);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putSiteSettings({ workspaceDeletionRule: choice }),
      (saved) =>
        `Workspace deletion approval: ${RULE_LABELS[saved.workspaceDeletionRule ?? choice]}.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Workspace deletion approval">
      <ChoiceGroup legend="Workspace deletion approval" stacked className="my-4">
        {(Object.keys(RULE_LABELS) as DeletionRule[]).map((r) => (
          <Radio
            key={r}
            name="workspace-deletion-rule"
            label={RULE_LABELS[r]}
            hint={RULE_HINTS[r]}
            checked={choice === r}
            disabled={!editable || mutation.pending}
            onChange={() => setChoice(r)}
          />
        ))}
      </ChoiceGroup>
      <p className="m-0 mb-3 text-sm text-console-muted">
        {editable
          ? "A deletion already requested keeps the rule it began under. Under either rule any site admin can cancel a deletion during its 30-day grace period."
          : "Only the Site owner can change this. Under either rule any site admin can cancel a deletion during its 30-day grace period."}
      </p>
      {editable && (
        <Button type="submit" variant="primary" disabled={mutation.pending || choice === rule}>
          Save approval rule
        </Button>
      )}
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
