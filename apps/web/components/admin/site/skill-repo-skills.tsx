"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { SkillRepoProblem } from "@kaiju/protocol";
import {
  getRepoFileDiff,
  getRepoRawFile,
  getRepoSkillDiff,
  reviewRepoSkill,
  updateFromSkillRepo,
  type RepoSkillDiff,
  type SkillRepoEntryView,
  type SkillRepoUpdateResult,
  type SkillRepoView,
} from "../../../lib/admin/api/site/skill-repos";
import {
  Badge,
  Button,
  Notice,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  eventTrigger,
  useConfirm,
  type BadgeTone,
} from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";
import { ReviewDiff } from "./skill-review-diff";

/** What to do about a skill Kaiju can't take from the repository, after the server's own message. */
const NEXT: Readonly<Record<SkillRepoProblem, string>> = {
  name_taken: "Nothing you must do: your skill keeps working.",
  package_rules: "Whoever keeps the repository has to fix it. Your version stays.",
  scan_block: "It can't be brought in. Whoever keeps the repository has to change it.",
  version_reused: "Your version stays until the repository raises the number.",
  version_not_newer: "Nothing to do: your version is the newer one.",
  needs_skill_level: "Upgrade Kaiju to get it. Until then your version stays.",
};

type Offered = SkillRepoEntryView & { readonly packageHash: string };
const canUpdate = (s: SkillRepoEntryView): s is Offered =>
  (s.state === "new" || s.state === "newer") && !s.editedHere && s.packageHash !== null;

/** A topic repository's skill an admin can look at and decide on (KOBE-1192). */
const canReview = (s: SkillRepoEntryView): s is Offered =>
  (s.state === "new" || s.state === "newer" || s.state === "rejected") && s.packageHash !== null;

const majorOf = (semver: string | null) => semver?.split(".")[0] ?? null;
/** A new major reaches no Workspace until an admin moves the Site default to it. */
const isNewMajor = (s: SkillRepoEntryView) =>
  s.installedSemver !== null && majorOf(s.installedSemver) !== majorOf(s.semver);

function stateOf(
  s: SkillRepoEntryView,
  site: boolean,
): { readonly label: string; readonly tone: BadgeTone } {
  if (s.editedHere && s.state === "newer")
    return { label: "Edited here, newer available", tone: "accent" };
  if (!site && (s.state === "new" || s.state === "newer"))
    return {
      label: s.state === "new" ? "New, waiting for approval" : "Update, waiting for approval",
      tone: "attention",
    };
  switch (s.state) {
    case "rejected":
      return { label: "Rejected", tone: "neutral" };
    case "new":
      return { label: "New", tone: "running" };
    case "newer":
      return { label: "Update available", tone: "running" };
    case "unchanged":
      return { label: "Up to date", tone: "neutral" };
    case "conflicting":
      return { label: "Name taken", tone: "attention" };
    case "invalid":
      return s.problem?.code === "version_not_newer"
        ? { label: "Older than yours", tone: "neutral" }
        : { label: "Can't be used", tone: "failed" };
    case "held_back":
      return { label: "Needs a newer Kaiju", tone: "attention" };
    case "gone":
      return { label: "No longer in the repo", tone: "neutral" };
  }
}

export function SkillRepoSkills({
  repo,
  onUpdated,
}: {
  readonly repo: SkillRepoView;
  readonly onUpdated: () => void;
}) {
  const update = useMutation();
  const compare = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [results, setResults] = useState<readonly SkillRepoUpdateResult[]>([]);
  const [shown, setShown] = useState<{ skill: Offered; diff: RepoSkillDiff } | null>(null);
  const heading = useRef<HTMLDivElement>(null);
  const site = repo.kind === "site";
  const offered = site ? repo.skills.filter(canUpdate) : [];

  async function bringIn(skills: readonly Offered[], trigger: HTMLElement | null): Promise<void> {
    const [only] = skills;
    if (!only) return;
    const one = skills.length === 1;
    const yes = await confirm(
      {
        title: one ? `Update ${only.name} to ${only.semver}?` : `Update ${skills.length} skills?`,
        description:
          "Kaiju publishes exactly the files shown here in the Catalog. Workspaces that use the Site default get them, except where they opted out. A new major version waits until you move the Site default to it in Skill tags.",
        confirmLabel: one ? "Update" : "Update all",
        tone: "primary",
      },
      trigger,
    );
    if (!yes) return;
    setResults([]);
    const done = await update.run(
      () =>
        updateFromSkillRepo(
          repo.id,
          skills.map(({ id, packageHash }) => ({ id, packageHash })),
        ),
      (r) => {
        const names = r.results.filter((x) => x.outcome === "updated").map((x) => x.name);
        setResults(
          r.results.filter((x) => x.outcome !== "updated" && x.outcome !== "already_there"),
        );
        return names.length > 0 ? `Updated: ${names.join(", ")}.` : null;
      },
    );
    setShown(null);
    if (done) onUpdated();
  }

  /** Exactly what is on the page: its files at its commit, or nothing (KOBE-1192). */
  async function decide(
    verb: "approve" | "reject",
    { skill, diff }: { skill: Offered; diff: RepoSkillDiff },
    trigger: HTMLElement | null,
  ): Promise<void> {
    const what = `${skill.name} ${skill.semver ?? ""}`.trim();
    const yes = await confirm(
      verb === "approve"
        ? {
            title: `Approve ${what}?`,
            description:
              skill.installedSemver === null
                ? `Kaiju publishes exactly the files shown here in the Catalog, with the tag ${repo.tag?.name ?? ""}. No Workspace gets it until it installs it.`
                : "Kaiju publishes exactly the files shown here in the Catalog. Workspaces that have the skill get them by the update choice of their install.",
            confirmLabel: "Approve",
            tone: "primary",
          }
        : {
            title: `Reject ${what}?`,
            description:
              "This version is not offered again. A later version is. Nothing changes for a version the Catalog already has.",
            confirmLabel: "Reject",
          },
      trigger,
    );
    if (!yes) return;
    await update.run(
      () =>
        reviewRepoSkill(repo.id, skill.id, verb, {
          commit: diff.commit,
          packageHash: skill.packageHash,
        }),
      () => (verb === "approve" ? `Approved ${what}.` : `Rejected ${what}.`),
    );
    setShown(null);
    // Also after a refusal: the repository may hold something else now.
    onUpdated();
  }

  async function open(skill: Offered): Promise<void> {
    const done = await compare.run(async () => {
      const res = await getRepoSkillDiff(repo.id, skill.id);
      if (res.ok) setShown({ skill, diff: res.data });
      return res;
    });
    if (done) heading.current?.querySelector<HTMLElement>("h3")?.focus();
  }

  const nameOf = (id: string) => repo.skills.find((s) => s.id === id)?.name ?? "A skill";
  return (
    <Section
      title={repo.tag ? `Skills for ${repo.tag.name}` : "Skills"}
      level={repo.tag ? 3 : 2}
      actions={
        offered.length > 1 && (
          <Button
            variant="primary"
            disabled={update.pending}
            onClick={(e) => void bringIn(offered, eventTrigger(e))}
          >
            Update all ({offered.length})
          </Button>
        )
      }
    >
      <MutationStatus error={update.error} notice={update.notice} />
      {results.length > 0 && (
        <Notice tone="warn">
          <p>Not updated:</p>
          <ul className="m-0 list-disc ps-6">
            {results.map((r) => (
              <li key={r.id}>
                {r.name ?? nameOf(r.id)}: {r.message}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <Table
        caption={
          repo.tag ? `Skills in the repository of ${repo.tag.name}` : "Skills in the repository"
        }
        hideCaption
      >
        <TableHead>
          <TableRow>
            <TableHeader>Skill</TableHeader>
            <TableHeader>Here</TableHeader>
            <TableHeader>In the repository</TableHeader>
            <TableHeader>State</TableHeader>
            <TableHeader>
              <span className="sr-only">Actions</span>
            </TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {repo.skills.map((s) => (
            <SkillRow
              key={s.id}
              skill={s}
              site={site}
              tag={repo.tag?.name ?? null}
              reviewable={!site && repo.active && repo.enabled}
              busy={update.pending || compare.pending}
              onCompare={(x) => void open(x)}
              onUpdate={(x, trigger) => void bringIn([x], trigger)}
            />
          ))}
        </TableBody>
      </Table>
      <MutationStatus error={compare.error} notice={null} />
      <div ref={heading}>
        {shown && (
          <Section
            level={3}
            title={`Changes in ${shown.skill.name} ${shown.skill.semver ?? ""}`}
            actions={
              <>
                <Button size="sm" onClick={() => setShown(null)}>
                  Close
                </Button>
                {site ? (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={update.pending}
                    onClick={(e) => void bringIn([shown.skill], eventTrigger(e))}
                  >
                    Update {shown.skill.name}
                  </Button>
                ) : (
                  <>
                    {shown.skill.state !== "rejected" && (
                      <Button
                        size="sm"
                        disabled={update.pending}
                        onClick={(e) => void decide("reject", shown, eventTrigger(e))}
                      >
                        Reject {shown.skill.name}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={update.pending}
                      onClick={(e) => void decide("approve", shown, eventTrigger(e))}
                    >
                      Approve {shown.skill.name}
                    </Button>
                  </>
                )}
              </>
            }
          >
            {!site && <Evidence skill={shown.skill} diff={shown.diff} />}
            <ReviewDiff
              diff={shown.diff}
              files={{
                diff: (path) => getRepoFileDiff(repo.id, shown.skill.id, path),
                raw: (path) => getRepoRawFile(repo.id, shown.skill.id, path),
              }}
            />
          </Section>
        )}
      </div>
      {confirmDialog}
    </Section>
  );
}

/** What an approval rests on beside the files: the commit and the scan. */
function Evidence({ skill, diff }: { readonly skill: Offered; readonly diff: RepoSkillDiff }) {
  return (
    <>
      <p className="m-0">
        From commit <code title={diff.commit}>{diff.commit.slice(0, 12)}</code>. Scan:{" "}
        {skill.verdict === "caution" ? "Caution" : "Pass, nothing flagged"}.
      </p>
      {diff.findings.length > 0 && (
        <ul className="m-0 mt-1 list-disc ps-6 text-sm" aria-label="Scan findings">
          {diff.findings.map((f, n) => (
            <li key={`${f.file}:${f.line}:${f.rule}:${n}`}>
              {f.category} ({f.rule}) in {f.file || "the package"}
              {f.line > 0 ? `, line ${f.line}` : ""}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function SkillRow({
  skill: s,
  site,
  tag,
  reviewable,
  busy,
  onCompare,
  onUpdate,
}: {
  readonly skill: SkillRepoEntryView;
  readonly site: boolean;
  /** The topic tag the repository is for; null for the site's own. */
  readonly tag: string | null;
  /** Approve and Reject are open: the repository decides its tag. */
  readonly reviewable: boolean;
  readonly busy: boolean;
  readonly onCompare: (s: Offered) => void;
  readonly onUpdate: (s: Offered, trigger: HTMLElement | null) => void;
}) {
  const state = stateOf(s, site);
  return (
    <TableRow>
      <TableRowHeader>
        {s.name}
        {s.summary && (
          <span className="block text-sm font-normal text-console-muted">{s.summary}</span>
        )}
      </TableRowHeader>
      <TableCell>{s.installedSemver ?? "—"}</TableCell>
      <TableCell>{s.semver ?? "—"}</TableCell>
      <TableCell>
        <Badge tone={state.tone}>{state.label}</Badge>
        {s.verdict === "caution" && (
          <Badge tone="attention" className="ms-1">
            Scan: Caution
          </Badge>
        )}
        {(s.state === "new" || s.state === "newer") && s.changelog && (
          <p className="m-0 mt-1 text-sm whitespace-pre-line">{s.changelog}</p>
        )}
        {site && canUpdate(s) && isNewMajor(s) && (
          <p className="m-0 mt-1 text-sm">
            A new major version: no Workspace gets it until you press Move Default to major{" "}
            {majorOf(s.semver)} in <Link href="/admin/site/skill-tags">Skill tags</Link>.
          </p>
        )}
        {s.problem && (
          <p className="m-0 mt-1 text-sm">
            {s.problem.message}{" "}
            {s.problem.code === "name_taken" && tag !== null
              ? `So it does not get the tag ${tag} here.`
              : NEXT[s.problem.code]}
          </p>
        )}
        {s.editedHere && s.state === "newer" && s.catalogSkillId && (
          <p className="m-0 mt-1 text-sm">
            It stays as your Site edited it.{" "}
            <Link href={`/admin/site/skill-tags/catalog/${encodeURIComponent(s.catalogSkillId)}`}>
              Compare or reset {s.name} to Kaiju
            </Link>
          </p>
        )}
        {s.state === "rejected" && (
          <p className="m-0 mt-1 text-sm">It is offered again when its version goes up.</p>
        )}
        {s.state === "gone" && (
          <p className="m-0 mt-1 text-sm">
            {site ? "Your" : "It lost the tag. Your"} version keeps working. Retire it if it
            isn&apos;t needed.
          </p>
        )}
      </TableCell>
      <TableCell>
        {reviewable && canReview(s) && (
          <Button size="sm" disabled={busy} onClick={() => onCompare(s)}>
            Review<span className="sr-only"> {s.name}</span>
          </Button>
        )}
        {site && canUpdate(s) && (
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" disabled={busy} onClick={() => onCompare(s)}>
              {s.state === "new" ? "View files" : "Compare"}
              <span className="sr-only"> of {s.name}</span>
            </Button>
            <Button size="sm" disabled={busy} onClick={(e) => onUpdate(s, eventTrigger(e))}>
              {s.state === "new" ? "Add" : "Update"}
              <span className="sr-only"> {s.name}</span>
            </Button>
          </div>
        )}
      </TableCell>
    </TableRow>
  );
}
