"use client";

import Link from "next/link";
import { useState } from "react";
import type { SkillRepoError } from "@kaiju/protocol";
import { addCeilingDomain } from "../../../lib/admin/api/site/egress";
import type { SkillRepoView } from "../../../lib/admin/api/site/skill-repos";
import { Button, Notice } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { DateTime } from "../parts";
import { useMutation } from "../use-resource";

/** What to do about a repository that can't be read, beside the server's own message. */
const NEXT: Readonly<Partial<Record<SkillRepoError, string>>> = {
  token_unreadable: "Enter the token again in Settings.",
  sign_in_refused:
    "For a private repository, enter a token that may read it in Settings. For a public one, check the address.",
  branch_not_found: "Check the branch in Settings.",
  folder_not_found: "Check the folder in Settings.",
  no_skills:
    "Each skill needs its own folder with a SKILL.md and a kaiju.skill.yaml. Check the folder in Settings.",
  timed_out: "Kaiju tries again by itself. You can also press Check now.",
  fetch_failed: "Kaiju tries again by itself. You can also press Check now.",
};

/** Its address, and when it was last read at which commit. */
export function RepoFacts({ repo }: { readonly repo: SkillRepoView }) {
  return (
    <>
      <p className="m-0 break-all">
        <code>{repo.url}</code>
      </p>
      <p className="m-0 mt-1 text-sm text-console-muted">
        {repo.direction === "back_up" ? "Last change pushed" : "Last check"}:{" "}
        {repo.lastCheckedAt ? <DateTime value={repo.lastCheckedAt} /> : "never"}
        {repo.commit && (
          <>
            {" "}
            · commit <code title={repo.commit}>{repo.commit.slice(0, 12)}</code>
          </>
        )}
      </p>
    </>
  );
}

/** Why there is nothing newer to see, and the way out. */
export function RepoProblem({
  repo,
  onAllowed,
}: {
  readonly repo: SkillRepoView;
  readonly onAllowed: () => void;
}) {
  const allow = useMutation();
  const [allowed, setAllowed] = useState(false);
  const backUp = repo.direction === "back_up";
  if (!repo.enabled)
    return (
      <Notice tone="info">
        <p>
          {repo.kind === "site"
            ? "This repository is off: Kaiju doesn't look for updates. The skills you have keep working, and a Kaiju upgrade still brings its own copies."
            : backUp
              ? "This backup is off: Kaiju pushes nothing. What is in the repository stays there."
              : "This repository is off: Kaiju doesn't look for changes, and the tag stays on the skills that have it now."}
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
              .run(() =>
                addCeilingDomain(
                  name,
                  repo.tag ? `Skills Repo of ${repo.tag.name}` : "Site Skills Repo",
                ),
              )
              .then((done) => {
                if (!done) return;
                setAllowed(true);
                onAllowed();
              })
          }
        >
          Allow {name} and {backUp ? "back up" : "check"}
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
        <p>
          {repo.host.name} is allowed now. Press{" "}
          {backUp ? "Back up now" : "Check now to read the repository"}.
        </p>
      </Notice>
    );
  if (backUp)
    return (
      <Notice tone="warn">
        <p>
          The last backup stopped. {repo.error.message} Kaiju tries again by itself. You can also
          press Back up now.
        </p>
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
