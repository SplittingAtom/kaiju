"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SkillRepoError } from "@kaiju/protocol";
import { addCeilingDomain } from "../../../lib/admin/api/site/egress";
import {
  checkSkillRepo,
  getSkillRepos,
  type SkillRepoView,
} from "../../../lib/admin/api/site/skill-repos";
import { Button, Notice, PageHeader, Section } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { SkillRepoSettings } from "./skill-repo-settings";
import { SkillRepoSkills } from "./skill-repo-skills";

/**
 * Skills Repos (KOBE-1190): the Site Skills Repo, where Kaiju's own skills come from. What the last
 * check found, Check now, each skill's version here and there with its changes, and Update. Nothing
 * is brought in until an admin presses Update.
 */

/** What to do about a repository that can't be read, beside the server's own message. */
const NEXT: Readonly<Partial<Record<SkillRepoError, string>>> = {
  token_unreadable: "Enter the token again in Settings below.",
  sign_in_refused:
    "For a private repository, enter a token that may read it in Settings below. For a public one, check the address.",
  branch_not_found: "Check the branch in Settings below.",
  folder_not_found: "Check the folder in Settings below.",
  no_skills:
    "Each skill needs its own folder with a SKILL.md and a kaiju.skill.yaml. Check the folder in Settings below.",
  timed_out: "Kaiju tries again by itself. You can also press Check now.",
  fetch_failed: "Kaiju tries again by itself. You can also press Check now.",
};

const POLL_MS = 2_000;

export function SkillReposPage() {
  const { state, reload } = useResource(getSkillRepos);
  const checking = state.status === "ready" && state.data.repos.some((r) => r.checking);
  // A check runs in the background: look again until it is done.
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [checking, reload]);
  return (
    <>
      <PageHeader title="Skills Repos" />
      <ResourceView state={state} label="Skills Repos">
        {(list) => (
          <>
            {!list.available && (
              <Notice tone="warn">
                <p>
                  This server can&apos;t check a repository: it needs object storage and the egress
                  proxy, which the Helm chart sets up.
                </p>
              </Notice>
            )}
            {list.repos
              .filter((r) => r.kind === "site")
              .map((repo) => (
                <SiteSkillsRepo
                  key={repo.id}
                  repo={repo}
                  available={list.available}
                  onChanged={reload}
                />
              ))}
          </>
        )}
      </ResourceView>
    </>
  );
}

function SiteSkillsRepo({
  repo,
  available,
  onChanged,
}: {
  readonly repo: SkillRepoView;
  readonly available: boolean;
  readonly onChanged: () => void;
}) {
  const check = useMutation();
  // Here, not in the form: saving remounts the form on the stored settings.
  const settings = useMutation();

  async function checkNow(): Promise<void> {
    if (await check.run(() => checkSkillRepo(repo.id))) onChanged();
  }

  return (
    <>
      <Section
        title="Site Skills Repo"
        description="Kaiju's own skills come from this git repository. Kaiju looks for new versions once a day; nothing changes until you press Update."
        actions={
          <Button
            disabled={check.pending || repo.checking || !repo.enabled || !available}
            onClick={() => void checkNow()}
          >
            {repo.checking ? "Checking…" : "Check now"}
          </Button>
        }
      >
        <p className="m-0 break-all">
          <code>{repo.url}</code>
        </p>
        <p className="m-0 mt-1 text-sm text-console-muted">
          Last check: {repo.lastCheckedAt ? <DateTime value={repo.lastCheckedAt} /> : "never"}
          {repo.commit && (
            <>
              {" "}
              · commit <code title={repo.commit}>{repo.commit.slice(0, 12)}</code>
            </>
          )}
        </p>
        <MutationStatus error={check.error} notice={null} />
        <RepoProblem repo={repo} onAllowed={() => void checkNow()} />
      </Section>
      {repo.skills.length > 0 && <SkillRepoSkills repo={repo} onUpdated={onChanged} />}
      <SkillRepoSettings
        key={`${repo.url} ${repo.branch} ${repo.folder} ${repo.enabled} ${repo.token?.hint ?? ""}`}
        repo={repo}
        mutation={settings}
        onSaved={onChanged}
      />
      <MutationStatus error={settings.error} notice={settings.notice} />
    </>
  );
}

/** Why there is nothing newer to see, and the way out. */
function RepoProblem({
  repo,
  onAllowed,
}: {
  readonly repo: SkillRepoView;
  readonly onAllowed: () => void;
}) {
  const allow = useMutation();
  const [allowed, setAllowed] = useState(false);
  if (!repo.enabled)
    return (
      <Notice tone="info">
        <p>
          This repository is off: Kaiju doesn&apos;t look for updates. The skills you have keep
          working, and a Kaiju upgrade still brings its own copies.
        </p>
      </Notice>
    );
  if (!repo.host.inCeiling) {
    const { name } = repo.host;
    return (
      <Notice tone="warn">
        <p>
          Kaiju can&apos;t reach the repository: {name} is not in the{" "}
          <Link href="/admin/site/egress">egress ceiling</Link>. Allowing it there also lets
          Workspace admins enable {name} for their agents.
        </p>
        <Button
          size="sm"
          className="mt-2"
          disabled={allow.pending || allowed}
          onClick={() =>
            void allow
              .run(() => addCeilingDomain(name, "Site Skills Repo"))
              .then((done) => {
                if (!done) return;
                setAllowed(true);
                onAllowed();
              })
          }
        >
          Allow {name} and check
        </Button>
        <MutationStatus error={allow.error} notice={null} />
      </Notice>
    );
  }
  if (!repo.error || repo.checking) return null;
  // The host was let in since: the next check settles it.
  if (repo.error.code === "host_not_allowed")
    return (
      <Notice tone="info">
        <p>{repo.host.name} is allowed now. Press Check now to read the repository.</p>
      </Notice>
    );
  return (
    <Notice tone="warn">
      <p>The last check could not read the repository. {repo.error.message}</p>
      {NEXT[repo.error.code] && <p>{NEXT[repo.error.code]}</p>}
      {repo.skills.length > 0 && <p>The list below is from the last check that worked.</p>}
    </Notice>
  );
}
