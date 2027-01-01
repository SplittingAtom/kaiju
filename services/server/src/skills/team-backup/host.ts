import {
  openGitCredential,
  readGitConnection,
  readGitConnectionSealedCredential,
  readGitSiteSettings,
  withTeam,
  type Envelope,
  type GitConnectionRecord,
  type KaijuDb,
} from "@kaiju/db";
import {
  GitHostError,
  type GitHostAdapter,
  type GitRepository,
  type GitRepositoryRef,
} from "../../git-hosts/adapter.js";
import { gitHostAdapter } from "../../git-hosts/factory.js";
import { gitWireSession } from "../../git-hosts/git-wire.js";
import type { GitHostNet } from "../../git-hosts/http.js";
import { gitHostTarget, type GitHostTarget } from "../../git-hosts/target.js";

/**
 * The host side of a Workspace's skill backup (KOBE-1194): the chosen git connection under the same
 * rules as every other push Kaiju makes with one (the Site's decision, Read and write, a repository
 * of the connected organization that is not public).
 */
export interface BackupHostDeps {
  readonly db: KaijuDb;
  readonly envelope: Envelope | undefined;
  readonly net: GitHostNet;
}

/** Why the backup can't work with this connection or repository, as the console says it. */
export class BackupRefusal extends Error {
  constructor(
    readonly code:
      "no_connection" | "not_writable" | "site_refused" | "credential" | "repository" | "public",
    message: string,
  ) {
    super(message);
    this.name = "BackupRefusal";
  }
}

export interface BackupHost {
  readonly connection: GitConnectionRecord;
  readonly repo: GitRepository;
  /** An isomorphic-git client that reaches only this repository, and what to keep out of errors. */
  readonly open: () => Promise<{
    readonly http: ReturnType<typeof gitWireSession>["http"];
    readonly secret: string;
  }>;
}

const PUSH_DEADLINE_MS = 10 * 60_000;

/** The connection's repository, checked now. Throws {@link BackupRefusal}. */
export async function backupHost(
  deps: BackupHostDeps,
  teamId: string,
  connectionId: string,
  ref: GitRepositoryRef,
): Promise<BackupHost> {
  const { connection, sealed } = await withTeam(deps.db, teamId, async (tx) => ({
    connection: await readGitConnection(tx, teamId, connectionId),
    sealed: await readGitConnectionSealedCredential(tx, teamId, connectionId),
  }));
  if (!connection || !sealed)
    throw new BackupRefusal("no_connection", "That git connection does not exist.");
  if (connection.accessLevel !== "read_write")
    throw new BackupRefusal(
      "not_writable",
      `The git connection "${connection.displayName}" is not at Read and write, so Kaiju can't push with it.`,
    );
  let target: GitHostTarget;
  try {
    target = gitHostTarget(await readGitSiteSettings(deps.db), connection.baseUrl, {
      allowHttp: deps.net.policy.allowHttp,
    });
  } catch {
    throw new BackupRefusal("site_refused", "This Site does not allow that git host now.");
  }
  let adapter: GitHostAdapter;
  try {
    if (!deps.envelope) throw new Error("no envelope key");
    const secret = openGitCredential(
      deps.envelope,
      { teamId, connectionId },
      sealed.credentialSealed,
      sealed.credentialKind,
    );
    adapter = gitHostAdapter({ connection, secret, target, net: deps.net });
  } catch {
    throw new BackupRefusal("credential", "The git connection's credential could not be opened.");
  }
  const repo = await repository(adapter, ref);
  const allowed =
    repo.visibility === "private" ||
    (repo.visibility === "internal" && connection.repoVisibility === "internal");
  if (!allowed)
    throw new BackupRefusal(
      "public",
      `${repo.fullName} is ${repo.visibility}, so Kaiju sends no Workspace skills to it. Use a private repository.`,
    );
  if (repo.archived)
    throw new BackupRefusal("repository", `${repo.fullName} is archived on the git host.`);
  return {
    connection,
    repo,
    open: async () => {
      const credential = await adapter.repositoryCredential(repo.name, "write");
      const { http } = gitWireSession({
        net: deps.net,
        target,
        repositoryUrl: repo.cloneUrl,
        credential: { username: credential.username, password: credential.password },
        maxRequestBytes: connection.pushLimitBytes,
        deadlineAt: Date.now() + PUSH_DEADLINE_MS,
      });
      return { http, secret: credential.password };
    },
  };
}

async function repository(adapter: GitHostAdapter, ref: GitRepositoryRef): Promise<GitRepository> {
  try {
    return await adapter.getRepository(ref);
  } catch (err) {
    if (err instanceof GitHostError && (err.code === "not_found" || err.code === "invalid_request"))
      throw new BackupRefusal(
        "repository",
        "That repository does not exist in the connected organization, or the connection can't see it.",
      );
    throw err;
  }
}
