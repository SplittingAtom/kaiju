"use client";

import { useEffect } from "react";
import {
  checkSkillRepo,
  getSkillRepos,
  type SkillRepoView,
} from "../../../lib/admin/api/site/skill-repos";
import { RepoFacts, RepoProblem } from "./skill-repo-status";
import { TopicSkillRepos } from "./skill-repos-topic";
import { Button, Notice, PageHeader, Section } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { SkillRepoSettings } from "./skill-repo-settings";
import { SkillRepoSkills } from "./skill-repo-skills";

/**
 * Skills Repos (KOBE-1190): the Site Skills Repo, where Kaiju's own skills come from. What the last
 * check found, Check now, each skill's version here and there with its changes, and Update. Nothing
 * is brought in until an admin presses Update. Below it, the repositories of topic tags (KOBE-1191).
 */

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
            <TopicSkillRepos
              repos={list.repos.filter((r) => r.kind === "topic")}
              available={list.available}
              onChanged={reload}
            />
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
        <RepoFacts repo={repo} />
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
