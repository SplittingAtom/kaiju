"use client";

import Link from "next/link";
import type { Project } from "../../lib/projects/api";
import { ResourceView } from "../admin/parts";
import { useResource } from "../admin/use-resource";
import { EmptyState, Section } from "../ui/console";
import { useProjectsMoved } from "./use-folder-events";
import { useFoldersApi } from "./use-folders";

/** The projects a shared folder is attached to (UI5); never conversations, not even how many. */
export function FolderUsedIn({ folder }: { readonly folder: Project }) {
  const api = useFoldersApi();
  const { state, reload } = useResource(() => api.usedIn(folder.id));
  useProjectsMoved(folder.teamId, reload);
  return (
    <Section
      title="Used in"
      description="The projects this folder is attached to. Conversations are private, so they are not shown."
    >
      <ResourceView state={state} label="the projects">
        {({ projects }) =>
          projects.length === 0 ? (
            <EmptyState title="Not attached to any project." />
          ) : (
            <ul aria-label="Projects using this folder" className="m-0 flex flex-col gap-1 ps-5">
              {projects.map((p) => (
                <li key={p.id}>
                  <Link href={`/me/projects/${p.id}`}>{p.name}</Link>
                  {p.archivedAt !== null && " (archived)"}
                </li>
              ))}
            </ul>
          )
        }
      </ResourceView>
    </Section>
  );
}
