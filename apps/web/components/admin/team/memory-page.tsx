"use client";

import { useMemo, useState, type FormEvent } from "react";
import {
  Button,
  Field,
  PageHeader,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../ui/console";
import { CuratorMemories } from "../../memory/curator-memories";
import { ExportPanel } from "../../memory/export-panel";
import { ImportPanel } from "../../memory/import-panel";
import { PolicyReadOnly } from "../../memory/policy-budget";
import { ProposalQueue } from "../../memory/proposals/proposal-queue";
import { ProposeItemToSite } from "../../memory/site-proposals/propose-item";
import { WorkspaceSiteQueue } from "../../memory/site-proposals/site-queue";
import { createSiteProposalsApi } from "../../../lib/memory/site-proposals-api";
import { MemoryQuality } from "../../memory/quality/memory-quality";
import { Workbench } from "../../memory/workbench/workbench";
import { isUuid } from "../../../lib/memory/ids";
import { useTeamAccess } from "../console-context";
import {
  getEffectiveMemory,
  getTeamMemory,
  putTeamMemory,
  type EffectiveMemory,
  type WorkspaceMemorySettings,
} from "../../../lib/admin/api/team/memory";
import { listTeamModels, modelName, type TeamModels } from "../../../lib/admin/api/team/models";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { MemorySwitchesForm, memoryNotice, type SwitchSpec } from "./memory-switches-form";

type WorkspaceSwitch = Exclude<keyof WorkspaceMemorySettings, "learningModelAlias">;

/** The Workspace's switches, each AND-ed with the Site's (KOBE-381, SM27). */
export const WORKSPACE_SWITCHES: readonly SwitchSpec<WorkspaceSwitch>[] = [
  {
    key: "memoryEnabled",
    label: "Allow memory in this workspace",
    hint: "The master switch. Off: agents get no notes (remember and recall) and no memories in this workspace; Site Policy still applies (only the site can turn it off). Nothing stored is deleted, and turning it back on brings everything back.",
  },
  {
    key: "projectMemoryEnabled",
    label: "Allow project notes",
    hint: "Notes shared with a project's members; an agent's write to them needs a member's approval.",
    needs: ["memoryEnabled"],
  },
  {
    key: "memoriesEnabled",
    label: "Allow memories",
    hint: "Short statements Kaiju knows about a person, this workspace and the site, given to the agent at the start of each run. Off keeps every memory stored.",
    needs: ["memoryEnabled"],
  },
  {
    key: "workspaceMemoriesEnabled",
    label: "Workspace memories",
    hint: "Memories everyone in this workspace shares, curated by team admins and memory stewards.",
    needs: ["memoryEnabled", "memoriesEnabled"],
  },
  {
    key: "siteMemoriesEnabled",
    label: "Site memories reach this workspace's runs",
    hint: "Knowledge the site's admins and stewards keep for every workspace. Site Policy reaches this workspace's runs even when this is off.",
    needs: ["memoryEnabled", "memoriesEnabled"],
  },
  {
    key: "learnEnabled",
    label: "Learn from this chat",
    hint: "People can ask Kaiju to suggest memories from a conversation and review every suggestion before anything is saved. Needs a learning model (below).",
    needs: ["memoryEnabled", "memoriesEnabled"],
  },
  {
    key: "siteProposalsEnabled",
    label: "Members may propose to the Site",
    hint: "Workspace memories can be proposed to the site. Only the statement and its reason leave this workspace, and only after a team admin confirms.",
    needs: ["memoryEnabled", "memoriesEnabled", "workspaceMemoriesEnabled"],
  },
];

/**
 * Workspace console › Memory (KOBE-155, KOBE-381, KOBE-385). **Memories** (the default): the
 * Workspace's memories for curators (Team admins and memory stewards: list, filters, edit,
 * archive, restore, pin, tags, import, export), Site memories and Site Policy read-only (Team
 * admins see the Policy text and change none of it); anyone else here reads only. **Settings**
 * (Team admins): the memory switches and learning model, AND-ed with the Site's; a switch off
 * stops use and deletes nothing. **Proposals** (curators, KOBE-397): members' pending Workspace
 * proposals to approve, send back or dismiss; `?proposal=<id>` (the bell) opens it there. **To
 * the Site** (curators, KOBE-404): this Workspace's Site proposals, the Team admins'
 * confirmation queue (stewards endorse); `?site_proposal=<id>` opens it. Curators also get
 * Propose to Site on each active Workspace memory. **Workbench** (curators, KOBE-958): which
 * shared memories an agent would get for a prompt, for all members or one member (MW-7, MW-13).
 */
export function TeamMemoryPage() {
  const access = useTeamAccess();
  const teamId = access.team.id;
  const curate = access.permissions.includes("team.memory.curate");
  const manage = access.permissions.includes("team.memory.manage");
  const [generation, setGeneration] = useState(0);
  const [proposal] = useState(() => idFromLocation("proposal"));
  const [siteProposal] = useState(() => idFromLocation("site_proposal"));
  const siteApi = useMemo(() => createSiteProposalsApi(teamId), [teamId]);
  const [tab] = useState(() => tabFromLocation());
  const opening = !curate
    ? "memories"
    : proposal !== null
      ? "proposals"
      : siteProposal !== null
        ? "site"
        : (tab ?? "memories");
  return (
    <>
      <PageHeader title="Memory" />
      <Tabs defaultValue={opening}>
        <TabsList label="Memory">
          <TabsTrigger value="memories">Memories</TabsTrigger>
          {curate && <TabsTrigger value="proposals">Proposals</TabsTrigger>}
          {curate && <TabsTrigger value="site">To the Site</TabsTrigger>}
          {curate && <TabsTrigger value="quality">Quality</TabsTrigger>}
          {curate && <TabsTrigger value="transfer">Import and export</TabsTrigger>}
          {curate && <TabsTrigger value="workbench">Workbench</TabsTrigger>}
          {manage && <TabsTrigger value="settings">Settings</TabsTrigger>}
        </TabsList>
        <TabsContent value="memories">
          <p className="m-0 mb-4 text-console-muted">
            Short statements Kaiju gives every agent in this workspace at the start of each run.
            {curate
              ? " Nothing is ever deleted: archive what should no longer be used."
              : " Only Team admins and memory stewards change them."}
          </p>
          <CuratorMemories
            key={generation}
            teamId={teamId}
            scopes={[
              { scope: "team", curate },
              { scope: "site", curate: false },
            ]}
            {...(curate
              ? {
                  rowExtra: (item) =>
                    item.scope === "team" ? <ProposeItemToSite item={item} api={siteApi} /> : null,
                }
              : {})}
          />
          <PolicyReadOnly teamId={teamId} />
        </TabsContent>
        {curate && (
          <TabsContent value="proposals">
            <ProposalQueue teamId={teamId} userId={access.user.id} focusId={proposal} />
          </TabsContent>
        )}
        {curate && (
          <TabsContent value="site">
            <WorkspaceSiteQueue teamId={teamId} focusId={siteProposal} api={siteApi} />
          </TabsContent>
        )}
        {curate && (
          <TabsContent value="quality">
            <MemoryQuality level="workspace" teamId={teamId} />
          </TabsContent>
        )}
        {curate && (
          <TabsContent value="transfer">
            <ImportPanel
              teamId={teamId}
              scope="team"
              onImported={() => setGeneration((g) => g + 1)}
            />
            <ExportPanel teamId={teamId} scope="team" />
          </TabsContent>
        )}
        {curate && (
          <TabsContent value="workbench">
            <Workbench
              level="team"
              teamId={teamId}
              rights={{ own: false, team: true, site: false, policy: false }}
            />
          </TabsContent>
        )}
        {manage && (
          <TabsContent value="settings">
            <TeamMemorySettings />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}

/** `?proposal=<uuid>` / `?site_proposal=<uuid>`: the bell's links. */
function idFromLocation(param: "proposal" | "site_proposal"): string | null {
  const id = new URLSearchParams(window.location.search).get(param);
  return id !== null && isUuid(id) ? id.toLowerCase() : null;
}

/** `?tab=proposals` or `?tab=site`: the console home's Review links (KOBE-850); `?tab=workbench`. */
function tabFromLocation(): "proposals" | "site" | "workbench" | null {
  const tab = new URLSearchParams(window.location.search).get("tab");
  return tab === "proposals" || tab === "site" || tab === "workbench" ? tab : null;
}

/** The Settings tab: the Workspace's memory switches and learning model (KOBE-155, KOBE-381). */
export function TeamMemorySettings() {
  const teamId = useTeamAccess().team.id;
  const { state, reload } = useResource(() => getTeamMemory(teamId));
  const effective = useResource(() => getEffectiveMemory(teamId));
  const models = useResource(() => listTeamModels(teamId));
  const saved = () => {
    reload();
    effective.reload();
  };
  return (
    <ResourceView state={state} label="memory settings">
      {(settings) => (
        <>
          <MemorySwitchesForm
            specs={WORKSPACE_SWITCHES}
            switches={settings}
            save={(change) => putTeamMemory(teamId, change)}
            onSaved={saved}
            notice={(s) => memoryNotice("in this workspace", s, "workspace")}
          />
          <ResourceView state={models.state} label="models">
            {(list) => (
              <LearningModelForm
                teamId={teamId}
                alias={settings.learningModelAlias}
                models={list}
                onSaved={saved}
              />
            )}
          </ResourceView>
          <ResourceView state={effective.state} label="what applies now">
            {(e) => <LearnStatus effective={e} />}
          </ResourceView>
        </>
      )}
    </ResourceView>
  );
}

function LearningModelForm({
  teamId,
  alias,
  models,
  onSaved,
}: {
  readonly teamId: string;
  readonly alias: string | null;
  readonly models: TeamModels;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [value, setValue] = useState(alias ?? "");
  const enabled = models.models.filter((m) => m.enabled);
  // A stored choice no longer enabled (or removed) stays visible so it can be cleared (review M2).
  const stale = alias !== null && !enabled.some((m) => m.alias === alias) ? alias : null;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putTeamMemory(teamId, { learningModelAlias: value === "" ? null : value }),
      (s) =>
        s.learningModelAlias === null
          ? "This workspace uses the site's learning model."
          : `This workspace's learning model is ${s.learningModelAlias}.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Learning model">
      <Field
        label="Learning model for this workspace"
        hint="When set, Learn from this chat uses this model instead of the site's learning model; None uses the site's. If the chosen model is not enabled here, Learn is unavailable and says why: it never falls back to another model or the conversation's model. Only models enabled in Workspace settings › Models are offered."
        className="my-4"
      >
        <Select value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">None</option>
          {stale !== null && <option value={stale}>{`${stale} (not enabled)`}</option>}
          {enabled.map((m) => (
            <option key={m.alias} value={m.alias}>
              {modelName(m)}
            </option>
          ))}
        </Select>
      </Field>
      <Button
        type="submit"
        variant="primary"
        disabled={mutation.pending || value === (alias ?? "")}
      >
        Save learning model
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}

function LearnStatus({ effective }: { readonly effective: EffectiveMemory }) {
  const learn = effective.learn;
  return (
    <p role="status" className="my-4 text-sm">
      {learn.available
        ? `Learn from this chat uses ${learn.alias} (${learn.source === "site" ? "the site's learning model" : "this workspace's learning model"}).`
        : `Learn from this chat is unavailable: ${learn.message}`}
    </p>
  );
}
