"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import {
  getGalleryAgent,
  getGalleryBuilderOptions,
  getGalleryVersion,
  listGalleryVersions,
  GALLERY_ORBIT_CODES,
  publishGalleryAgent,
  saveGalleryAgent,
  setGalleryAgentMemory,
  type GalleryAgentDetail,
} from "../../../lib/admin/api/site/gallery";
import { SITE_TAB_HREF } from "../../../lib/agents/redirects";
import {
  firstSectionWithError,
  fromFrontmatter,
  validateForm,
  type EditorSection,
  type FieldErrors,
} from "../../../lib/admin/agent-builder/form-model";
import type { ApiError, ApiResult } from "../../../lib/api/client";
import type { SkillChoices } from "../../../lib/admin/api/team/skill-choices";
import {
  Button,
  EmptyState,
  Notice,
  PageHeader,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  useConfirm,
  useUnsavedChanges,
} from "../../ui/console";
import { useSiteAccess } from "../console-context";
import { MutationStatus } from "../error-notice";
import { GalleryOrbitDialog } from "./gallery-orbit-dialog";
import { DateTime, ResourceView } from "../parts";
import { galleryDraftTarget } from "../../../lib/agents/draft-api";
import { AgentEditor } from "../team/agent-builder/agent-editor";
import { BuilderSourcesContext, type BuilderSources } from "../team/agent-builder/builder-sources";
import { DangerousBadge } from "../team/agent-builder/dangerous-badge";
import { MEMORY_SETTING_LABELS, MemorySetting } from "../team/agent-builder/memory-setting";
import { useDraftSync } from "../team/agent-builder/use-draft-sync";
import { useMutation, useResource } from "../use-resource";
import { CustomizedBadge, UpdateAvailable } from "./gallery-customization";

/** The gallery list is the Agents page's Site tab (KOBE-570). */
const HOME = SITE_TAB_HREF;
const NO_SKILLS: ApiResult<SkillChoices> = {
  ok: true,
  status: 200,
  data: { personal: [], team: [], catalog: [] },
};

/** The site's models and active connectors; skills are typed by name (none are the site's own). */
function useGallerySources(): BuilderSources {
  const { siteRole } = useSiteAccess();
  return useMemo(() => {
    const options = () => getGalleryBuilderOptions();
    return {
      models: async () => {
        const res = await options();
        return res.ok ? { ...res, data: res.data.models } : res;
      },
      connectors: async () => {
        const res = await options();
        return res.ok ? { ...res, data: res.data.connectors } : res;
      },
      skills: async () => NO_SKILLS,
      // AC1: site admins (Owner, Admin) may use Dangerous mode; the server checks it again.
      mayDangerous: siteRole === "owner" || siteRole === "admin",
      modelsHint:
        "Models in the site's catalog. Each team runs the agent with the models it enabled.",
    };
  }, [siteRole]);
}

/**
 * Edit a gallery agent (KOBE-494): the shared agent editor (KOBE-1031, AB-12) at site scope, for
 * site admins. Save draft, then Publish a new immutable version (D19). The first edit marks the agent
 * Customized: upgrades no longer change it until it is reset to the repository definition.
 */
export function GalleryAgentEditor({ agentId }: { readonly agentId: string }) {
  const { state } = useResource(() => getGalleryAgent(agentId));
  const sources = useGallerySources();
  if (state.status !== "ready") {
    return (
      <>
        <p className="m-0 mb-1 text-sm">
          <Link href={HOME}>Gallery agents</Link>
        </p>
        <ResourceView state={state} label="gallery agent">
          {() => null}
        </ResourceView>
      </>
    );
  }
  return (
    <BuilderSourcesContext.Provider value={sources}>
      <Editor initial={state.data.agent} />
    </BuilderSourcesContext.Provider>
  );
}

const baselineOf = (agent: GalleryAgentDetail) => ({
  form: fromFrontmatter(agent.frontmatter),
  prompt: agent.prompt,
  memory: agent.draftMemory ?? null,
});

function Editor({ initial }: { readonly initial: GalleryAgentDetail }) {
  const viewerId = useSiteAccess().user.id;
  const [agent, setAgent] = useState(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const [baseline, setBaseline] = useState(() => baselineOf(initial));
  const [form, setForm] = useState(baseline.form);
  const [prompt, setPrompt] = useState(baseline.prompt);
  const [memory, setMemory] = useState(baseline.memory);
  const [section, setSection] = useState<EditorSection>("overview");
  const [attempted, setAttempted] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const publishButton = useRef<HTMLButtonElement>(null);
  // KOBE-1033: Publish refused for want of a passing Orbit run (pick a Workspace or override).
  const [orbitRefusal, setOrbitRefusal] = useState<ApiError | null>(null);

  const readOnly = Boolean(agent.archivedAt);
  const validation = useMemo(() => validateForm(form, prompt), [form, prompt]);
  const errors: FieldErrors = attempted && !validation.ok ? validation.errors : {};
  const dirty = JSON.stringify({ form, prompt, memory }) !== JSON.stringify(baseline);
  useUnsavedChanges(dirty);

  function apply(next: GalleryAgentDetail) {
    const fresh = baselineOf(next);
    setAgent(next);
    setBaseline(fresh);
    setForm(fresh.form);
    setPrompt(fresh.prompt);
    setMemory(fresh.memory);
    setAttempted(false);
  }

  // The live draft (KOBE-1031): a draft change answers the plain agent, so read it again for the
  // Customized marker.
  const target = useMemo(
    () => (agent.archivedAt ? null : galleryDraftTarget(agent.id)),
    [agent.id, agent.archivedAt],
  );
  const read = async () => {
    const res = await getGalleryAgent(agent.id);
    return res.ok ? res.data.agent : null;
  };
  const sync = useDraftSync({
    target,
    agent,
    viewerId,
    form,
    prompt,
    memory,
    dirty,
    read,
    apply: (next, text) => {
      apply(next);
      if (text !== undefined) setNotice(text);
      void read().then((fresh) => {
        if (fresh && fresh.revision === next.revision) setAgent(fresh);
      });
    },
    edit: (next) => {
      setForm(next.form);
      setPrompt(next.prompt);
      setMemory(next.memory);
    },
  });

  async function save() {
    setAttempted(true);
    if (!validation.ok) {
      const fix = firstSectionWithError(validation.errors);
      if (fix) setSection(fix);
      return;
    }
    const body = {
      frontmatter: validation.definition.frontmatter as Record<string, unknown>,
      prompt: validation.definition.prompt,
      ...(memory !== baseline.memory ? { memory } : {}),
    };
    setNotice(null);
    await mutation.run(
      async () => {
        const res = await saveGalleryAgent(agent, body);
        if (res.ok) apply(res.data.agent);
        if (!res.ok && res.error.code === "dangerous_mode_forbidden") setSection("capabilities");
        if (!res.ok) sync.onSaveError(res.error);
        return res;
      },
      () => "Draft saved.",
    );
  }

  async function publish() {
    const yes = await confirm(
      {
        title: `Publish ${agent.name} to every team?`,
        description:
          "The saved draft becomes a new version of this gallery agent. Threads keep the version they started with; team forks keep theirs.",
        confirmLabel: "Publish",
        tone: "primary",
      },
      publishButton.current,
    );
    if (!yes) return;
    await publishWith({});
  }

  /** Publishes; a refusal for want of an Orbit run opens the Orbit dialog (KOBE-1033). */
  async function publishWith(choice: Parameters<typeof publishGalleryAgent>[1]) {
    let refused: ApiError | null = null;
    const done = await mutation.run(
      async () => {
        const res = await publishGalleryAgent(agent, choice);
        if (!res.ok && GALLERY_ORBIT_CODES.has(res.error.code)) refused = res.error;
        if (res.ok && "version" in res.data) {
          // The publish answer predates the Customized marker: read the agent again.
          const fresh = await getGalleryAgent(agent.id);
          apply(fresh.ok ? fresh.data.agent : res.data.agent);
          setHistoryKey((k) => k + 1);
        }
        return res;
      },
      (data) =>
        "version" in data
          ? `Published v${data.version.version}.`
          : "Orbit is running; the version is published when it passes.",
    );
    if (refused) {
      mutation.clear();
      setOrbitRefusal(refused);
    } else if (done) setOrbitRefusal(null);
  }

  return (
    <>
      <PageHeader
        title={agent.name}
        back={<Link href={HOME}>Gallery agents</Link>}
        actions={
          <>
            <CustomizedBadge gallery={agent.gallery} />
            {agent.dangerous && <DangerousBadge />}
          </>
        }
      />
      {agent.archivedAt ? (
        <Notice tone="warn">
          <p>This gallery agent is archived, so it can&apos;t be changed.</p>
        </Notice>
      ) : agent.gallery?.key && !agent.gallery.customized ? (
        <p className="text-sm text-console-muted">
          This agent follows the repository definition and updates with each release. Saving a
          change marks it Customized: releases then leave it as you made it, until you reset it to
          the repository.
        </p>
      ) : null}
      <UpdateAvailable
        agentId={agent.id}
        name={agent.name}
        gallery={agent.gallery}
        always
        onReset={(next) => {
          apply(next);
          setHistoryKey((k) => k + 1);
        }}
      />
      <MutationStatus
        error={orbitRefusal ? null : mutation.error}
        notice={notice ?? mutation.notice}
      />
      {orbitRefusal && (
        <GalleryOrbitDialog
          agentId={agent.id}
          name={agent.name}
          refusal={orbitRefusal}
          pending={mutation.pending}
          error={mutation.error}
          returnFocus={() => publishButton.current}
          onClose={() => {
            mutation.clear();
            setOrbitRefusal(null);
          }}
          onRun={(teamId) => publishWith({ orbitTeamId: teamId, rerun: true, confirmOrbit: true })}
          onOverride={(reason) => publishWith({ override: { reason } })}
        />
      )}
      {sync.notices}
      <AgentEditor
        announce={sync.announce}
        section={section}
        onSectionChange={setSection}
        form={form}
        prompt={prompt}
        errors={errors}
        readOnly={readOnly}
        onFormChange={setForm}
        onPromptChange={setPrompt}
        onSubmit={() => void save()}
        actions={
          readOnly ? undefined : (
            <div className="my-4 flex flex-wrap items-center gap-2">
              <Button variant="primary" disabled={mutation.pending} onClick={() => void save()}>
                Save draft
              </Button>
              <Button
                ref={publishButton}
                disabled={dirty || mutation.pending}
                onClick={() => void publish()}
              >
                Publish…
              </Button>
              <span className="text-sm text-console-muted">
                {dirty
                  ? "Save your changes to publish them."
                  : agent.currentVersion === null
                    ? "Never published."
                    : `Current version: v${agent.currentVersion}.`}
              </span>
            </div>
          )
        }
        slots={{
          standing: {
            scope: "gallery",
            currentVersion: agent.currentVersion,
            suspended: false,
            archived: Boolean(agent.archivedAt),
            dangerous: agent.dangerous === true,
          },
          capabilitiesTop: sync.pending,
          draftMemory: { value: memory, onChange: setMemory },
          capabilities: (
            <MemorySetting
              key={`${agent.currentVersion ?? 0}:${historyKey}`}
              agentId={agent.id}
              api={{
                readVersion: (version) => getGalleryVersion(agent.id, version),
                save: (memory) => setGalleryAgentMemory(agent.id, memory),
              }}
              currentVersion={agent.currentVersion}
              canChange={!readOnly}
              busy={mutation.pending}
              onChanged={(result, memory) =>
                void mutation.run(
                  async () => {
                    // As after a publish: the answer predates the Customized marker, read it again.
                    const fresh = await getGalleryAgent(agent.id);
                    apply(fresh.ok ? fresh.data.agent : result.agent);
                    setHistoryKey((k) => k + 1);
                    return fresh;
                  },
                  () =>
                    `Memory set to ${MEMORY_SETTING_LABELS[memory].label.toLowerCase()} in v${result.version.version}.`,
                )
              }
            />
          ),
          test: (
            <p className="my-4 text-sm text-console-muted">
              Gallery agents have no test chat in the site console. Once published, try the agent
              from a conversation in any Workspace.
            </p>
          ),
          history: (
            <>
              {sync.revisions}
              <GalleryVersions key={historyKey} agentId={agent.id} current={agent.currentVersion} />
            </>
          ),
        }}
      />
      {confirmDialog}
    </>
  );
}

/** Published versions, newest first: by the repository seed or by a site admin. */
function GalleryVersions({
  agentId,
  current,
}: {
  readonly agentId: string;
  readonly current: number | null;
}) {
  const { state } = useResource(() => listGalleryVersions(agentId));
  return (
    <Section id="gallery-history-title" title="Version history">
      <ResourceView state={state} label="versions">
        {(versions) =>
          versions.length === 0 ? (
            <EmptyState title="Nothing is published yet." />
          ) : (
            <Table caption="Versions">
              <TableHead>
                <TableRow>
                  <TableHeader>Version</TableHeader>
                  <TableHeader>Published</TableHeader>
                  <TableHeader>From</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {versions.map((v) => (
                  <TableRow key={v.version}>
                    <TableRowHeader>
                      v{v.version}
                      {v.version === current && " (current)"}
                      {v.memory !== undefined && v.memory !== "all" && (
                        <div className="text-sm font-normal text-console-muted">
                          Memory: {MEMORY_SETTING_LABELS[v.memory].label}
                        </div>
                      )}
                    </TableRowHeader>
                    <TableCell>
                      <DateTime value={v.publishedAt} />
                    </TableCell>
                    <TableCell>{v.publishedBy === null ? "Repository" : "Site admin"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        }
      </ResourceView>
    </Section>
  );
}
