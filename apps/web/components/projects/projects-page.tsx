"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { projectPermissions } from "@kaiju/protocol";
import { worded, type Project, type ProjectInput } from "../../lib/projects/api";
import { useTeamAccess } from "../admin/console-context";
import { ErrorNotice, PageMutationStatus } from "../admin/error-notice";
import { DateTime, ResourceView } from "../admin/parts";
import { useResource } from "../admin/use-resource";
import { useProjectMutation } from "./use-project-mutation";
import {
  Checkbox,
  EntityPanel,
  ListEmpty,
  ListSection,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  useEntityPanel,
} from "../ui/console";
import { EMPTY_PROJECT, PROJECT_AUDIENCE_HINT, ProjectForm } from "./project-form";
import { useOpenOnNew } from "./use-open-on-new";
import { useProjectAgents, useProjectsApi } from "./use-projects";

/** The list's heading (focus target). */
const HEADING = "projects-list";

/**
 * Projects of the active team (`/v1/projects`, KOBE-161): the ones you can see, and create.
 * List first (KOBE-999, LP-C): "Projects (N)" with a + that opens New project in a side panel.
 */
export function ProjectsPage() {
  const access = useTeamAccess();
  const api = useProjectsApi();
  const agents = useProjectAgents(api);
  const [archived, setArchived] = useState(false);
  const mutation = useProjectMutation();
  const canCreate = projectPermissions(access.role, undefined).create;
  const panel = useEntityPanel<never>();
  const { state, reload } = useResource(() => api.list(archived));
  const ownerless = useOwnerless(access.role === "team_admin");
  // A fresh form each time the panel opens: a discarded draft doesn't come back.
  const [formKey, setFormKey] = useState(0);

  useOpenOnNew(canCreate, () => openCreate(null));

  function openCreate(opener: HTMLElement | null) {
    mutation.clear();
    setFormKey((n) => n + 1);
    panel.create(opener);
  }

  async function create(input: ProjectInput) {
    const done = await mutation.run(
      async () => worded(await api.create(input)),
      (p) => `Created ${p.name}.`,
    );
    if (done) {
      panel.close();
      reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Projects"
        description="A project gathers instructions, files, memory and shared conversations for the people working on something together."
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ListSection
        id={HEADING}
        title="Projects"
        count={state.status === "ready" ? state.data.length : null}
        {...(canCreate ? { addLabel: "New project", onAdd: openCreate } : {})}
        addRef={panel.addRef}
        actions={
          <Checkbox
            label="Show archived projects"
            checked={archived}
            onChange={(e) => {
              setArchived(e.target.checked);
              reload();
            }}
          />
        }
      >
        <ResourceView state={state} label="projects">
          {(projects) =>
            projects.length === 0 ? (
              <ListEmpty
                title="No projects yet."
                {...(canCreate ? { addLabel: "New project", onAdd: openCreate } : {})}
              >
                {canCreate ? "Create one to share instructions and files." : null}
              </ListEmpty>
            ) : (
              <ProjectTable projects={projects} ownerless={ownerless} />
            )
          }
        </ResourceView>
      </ListSection>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title="New project"
        description={PROJECT_AUDIENCE_HINT}
      >
        <ProjectForm
          key={formKey}
          initial={EMPTY_PROJECT}
          agents={agents}
          submitLabel="Create project"
          disabled={false}
          pending={mutation.pending}
          onSubmit={(input) => void create(input)}
        />
        {mutation.error && <ErrorNotice error={mutation.error} />}
      </EntityPanel>
    </>
  );
}

function ProjectTable({
  projects,
  ownerless,
}: {
  readonly projects: readonly Project[];
  /** Team admins see the projects that lost their last owner (PR5, "No owner: assign one"). */
  readonly ownerless: ReadonlySet<string>;
}) {
  return (
    <Table caption="Projects you can see" hideCaption>
      <TableHead>
        <TableRow>
          <TableHeader>Project</TableHeader>
          <TableHeader>Your role</TableHeader>
          <TableHeader numeric>Files</TableHeader>
          <TableHeader>Updated</TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {projects.map((p) => (
          <TableRow key={p.id}>
            <TableRowHeader>
              <Link href={`/me/projects/${p.id}`}>{p.name}</Link>
              {p.archivedAt !== null && " (archived)"}
              {ownerless.has(p.id) && (
                <div className="text-sm font-normal">
                  <Link href={`/me/projects/${p.id}#project-owner`}>No owner: assign one</Link>
                </div>
              )}
              {p.description && (
                <div className="text-sm font-normal text-console-muted">{p.description}</div>
              )}
            </TableRowHeader>
            <TableCell>{p.myRole ?? "Team admin"}</TableCell>
            <TableCell numeric>{p.fileCount}</TableCell>
            <TableCell>
              <DateTime value={p.updatedAt} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Ids of the projects without an owner (team admins only; nothing when it cannot be read). */
function useOwnerless(teamAdmin: boolean): ReadonlySet<string> {
  const api = useProjectsApi();
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!teamAdmin) return;
    let current = true;
    void api.noOwner().then((res) => {
      if (current && res.ok) setIds(new Set(res.data.map((p) => p.id)));
    });
    return () => {
      current = false;
    };
  }, [api, teamAdmin]);
  return ids;
}
