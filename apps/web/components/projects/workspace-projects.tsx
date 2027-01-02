"use client";

/**
 * The active workspace's projects as the chat sees them (Workspaces FP1-FP4, CM8; KOBE-581): the
 * readable projects by slug (names, roles and the "All projects (n)" count) and the member's own
 * checkouts (the "editing" marks, writable folders and the editor's controls). Read lazily: the
 * first `ensure()` (the Files tree shows a projects/ folder, a project file opens, a project
 * header's menu opens) loads both; `reload()` after a checkout, commit or discard. Without the
 * provider (pages outside the chat) every project folder stays read-only, as before.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { WorkspaceEventFeed } from "../../lib/files/workspace-events";
import { createProjectsApi, type Project, type ProjectsApi } from "../../lib/projects/api";
import {
  createCommitsApi,
  type ProjectCheckout,
  type ProjectCommitsApi,
} from "../../lib/projects/commits-api";
import { createFoldersApi, type FoldersApi } from "../../lib/folders/api";
import { createAttachedApi } from "../../lib/folders/attached-api";
import { AttachedFoldersStore } from "../../lib/folders/attached-store";
import { createDirectFiles, type DirectFiles } from "../../lib/projects/direct-files";
import { createDirectSaveApi, reportingOldLists } from "../../lib/projects/direct-save";
import { editsDirectly } from "../../lib/projects/workspace";
import type { RepoApi } from "../../lib/projects/repo-api";
import {
  useWorkspaceRepos,
  type GitConnections,
  type RepoInfo,
  type RepoNotice,
} from "./workspace-repos";

export interface WorkspaceProjects {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly bySlug: ReadonlyMap<string, Project>;
  /** The member's checkouts by slug. */
  readonly checkouts: ReadonlyMap<string, ProjectCheckout>;
  readonly checkedOut: ReadonlySet<string>;
  /**
   * Slugs whose folders take the member's changes: checked out, or saved directly (KOBE-1203), the
   * shared folders they can edit too (KOBE-1204).
   */
  readonly writable: ReadonlySet<string>;
  /** Saving directly: what the tree, the editor and the pages change files with (KOBE-1203). */
  readonly direct: DirectFiles;
  /** Projects the member can read (not archived): the "All projects (n)" link. */
  readonly total: number;
  /**
   * KOBE-1204: the Workspace's shared folders by slug, archived ones too (a mounted one is not a
   * project). Never in `bySlug`.
   */
  readonly folders: ReadonlyMap<string, Project>;
  readonly foldersStatus: "idle" | "loading" | "ready" | "error";
  readonly foldersApi: FoldersApi;
  /** KOBE-1209: what is attached to the projects and conversations on screen. */
  readonly attached: AttachedFoldersStore;
  readonly projects: ProjectsApi;
  readonly commits: ProjectCommitsApi;
  /** KOBE-768: each live Repo's repository, mirror and the member's working copy, by project id. */
  readonly repos: ReadonlyMap<string, RepoInfo>;
  readonly repoApi: RepoApi;
  /** The Workspace's git connections; null until read (or unreadable, or nothing to convert). */
  readonly git: GitConnections | null;
  /** Conversions that finished or failed while the panel was open. */
  readonly notices: readonly RepoNotice[];
  dismissNotice(key: string): void;
  reloadRepo(projectId: string): void;
  /** Read the git connections again (a dialog opens). */
  reloadGit(): void;
  ensure(): void;
  reload(): void;
  /** Reloads by itself when the Workspace's projects change. */
  readonly live: boolean;
}

const Context = createContext<WorkspaceProjects | null>(null);

export function useWorkspaceProjects(): WorkspaceProjects | null {
  return useContext(Context);
}

const EMPTY_SET: ReadonlySet<string> = new Set();

interface Loaded {
  readonly projects: readonly Project[];
  readonly checkouts: readonly ProjectCheckout[];
}

interface LoadedFolders {
  readonly status: WorkspaceProjects["foldersStatus"];
  readonly folders: readonly Project[];
}

export function WorkspaceProjectsProvider({
  teamId,
  fetchFn,
  events,
  conversionPollMs,
  children,
}: {
  readonly teamId: string;
  /** Once read, the projects are read again when the Workspace's change (a save mode, KOBE-1203). */
  readonly events?: WorkspaceEventFeed | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  /** How often a running conversion is read at first (tests shorten it). */
  readonly conversionPollMs?: number | undefined;
  readonly children: ReactNode;
}) {
  const projects = useMemo(() => createProjectsApi(teamId, fetchFn), [teamId, fetchFn]);
  const commits = useMemo(() => createCommitsApi(teamId, fetchFn), [teamId, fetchFn]);
  const foldersApi = useMemo(() => createFoldersApi(teamId, fetchFn), [teamId, fetchFn]);
  const attached = useMemo(
    () => new AttachedFoldersStore(createAttachedApi(teamId, fetchFn)),
    [teamId, fetchFn],
  );
  const [status, setStatus] = useState<WorkspaceProjects["status"]>("idle");
  const [loaded, setLoaded] = useState<Loaded>({ projects: [], checkouts: [] });
  const [folders, setFolders] = useState<LoadedFolders>({ status: "idle", folders: [] });
  const seq = useRef(0);
  /** "idle" | "loading" | "ready" | "error", read by `ensure` without re-creating it. */
  const current = useRef<WorkspaceProjects["status"]>("idle");
  const setBoth = useCallback((next: WorkspaceProjects["status"]) => {
    current.current = next;
    setStatus(next);
  }, []);

  const reload = useCallback(() => {
    const n = ++seq.current;
    if (current.current !== "ready") setBoth("loading");
    setFolders((was) => (was.status === "ready" ? was : { ...was, status: "loading" }));
    void Promise.all([projects.list(false), commits.myCheckouts(), foldersApi.list(true)]).then(
      ([list, mine, shared]) => {
        if (n !== seq.current) return;
        // Folders that can't be read leave the projects as they are; the last ones read stay.
        if (shared.ok) setFolders({ status: "ready", folders: shared.data });
        else {
          console.warn("files: could not read the shared folders", shared.error);
          setFolders((was) => ({ ...was, status: "error" }));
        }
        // Either unreadable: an error state (never "no checkouts", which would lock working
        // copies read-only); the next ensure() tries again.
        if (!list.ok || !mine.ok) {
          console.warn("files: could not read the projects or checkouts", {
            projects: list.ok ? null : list.error,
            checkouts: mine.ok ? null : mine.error,
          });
          setBoth("error");
          return;
        }
        setLoaded({ projects: list.data, checkouts: mine.data });
        setBoth("ready");
      },
    );
  }, [projects, commits, foldersApi, setBoth]);

  // A refused save (no longer an editor, archived meanwhile, or saved the other way by now) reads
  // the lists again, so that the rail and the open editors show what the member may do now.
  const direct = useMemo(
    () =>
      createDirectFiles(
        reportingOldLists(createDirectSaveApi(teamId, fetchFn), reload),
        projects.files,
      ),
    [teamId, fetchFn, projects, reload],
  );

  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const idle = status === "idle";
  useEffect(() => {
    if (idle) return;
    return events?.subscribe((moved) => {
      if (!moved.projects) return;
      reloadRef.current();
      if (moved.folders) attached.reload();
    });
  }, [events, idle, attached]);

  const ensure = useCallback(() => {
    if (current.current === "idle" || current.current === "error") reload();
  }, [reload]);

  const repoState = useWorkspaceRepos({
    teamId,
    fetchFn,
    projects: loaded.projects,
    status,
    commits,
    reload,
    pollMs: conversionPollMs,
  });

  const value = useMemo<WorkspaceProjects>(() => {
    const bySlug = new Map(loaded.projects.map((p) => [p.slug, p]));
    const checkouts = new Map(loaded.checkouts.map((c) => [c.slug, c]));
    // Only a known, live project's checkout makes its folder writable (an archived or unknown
    // one stays read-only, as the server would refuse its writes).
    const writable = [...checkouts.keys()].filter((slug) => bySlug.get(slug)?.archivedAt === null);
    const savedDirectly = [...loaded.projects, ...folders.folders]
      .filter(editsDirectly)
      .map((p) => p.slug);
    const all = [...writable, ...savedDirectly];
    return {
      writable: all.length === 0 ? EMPTY_SET : new Set(all),
      direct,
      live: events !== undefined,
      status,
      bySlug,
      checkouts,
      checkedOut: writable.length === 0 ? EMPTY_SET : new Set(writable),
      total: loaded.projects.filter((p) => p.archivedAt === null).length,
      folders: new Map(folders.folders.map((f) => [f.slug, f])),
      foldersStatus: folders.status,
      foldersApi,
      attached,
      projects,
      commits,
      ...repoState,
      ensure,
      reload,
    };
  }, [
    status,
    loaded,
    folders,
    foldersApi,
    projects,
    commits,
    direct,
    events,
    repoState,
    ensure,
    reload,
  ]);

  return <Context value={value}>{children}</Context>;
}
