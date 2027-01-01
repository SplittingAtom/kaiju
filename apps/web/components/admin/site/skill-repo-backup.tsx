"use client";

import type { SkillRepoDirection } from "@kaiju/protocol";
import { confirmPublicRepo, type SkillRepoView } from "../../../lib/admin/api/site/skill-repos";
import {
  Button,
  ChoiceGroup,
  Notice,
  Radio,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { DateTime } from "../parts";
import { useMutation } from "../use-resource";

/** What a topic tag's repository is for (KOBE-1197): one direction per tag. */
export function DirectionChoice({
  name,
  value,
  onChange,
}: {
  readonly name: string;
  readonly value: SkillRepoDirection;
  readonly onChange: (direction: SkillRepoDirection) => void;
}) {
  return (
    <ChoiceGroup
      stacked
      legend="Direction"
      hint={
        value === "get"
          ? "The repository alone decides which skills have the tag."
          : "You set the tag by hand. Kaiju pushes the tagged, approved Catalog skills to the repository and removes the ones that lose the tag."
      }
    >
      <Radio
        name={name}
        label="Get skills from the repo"
        checked={value === "get"}
        onChange={() => onChange("get")}
      />
      <Radio
        name={name}
        label="Back up to the repo"
        checked={value === "back_up"}
        onChange={() => onChange("back_up")}
      />
    </ChoiceGroup>
  );
}

/** How the backup of a tag's skills is doing, and what it waits for. */
export function TopicBackup({
  repo,
  onChanged,
}: {
  readonly repo: SkillRepoView;
  readonly onChanged: () => void;
}) {
  const confirm = useMutation();
  const { backup } = repo;
  const tag = repo.tag?.name ?? "";
  if (!backup) return null;

  async function allowPublic(): Promise<void> {
    if (await confirm.run(() => confirmPublicRepo(repo.id, repo.url))) onChanged();
  }

  return (
    <>
      {repo.enabled && backup.confirmPublic && (
        <Notice tone="warn">
          <p>
            Anyone can read this repository. Nothing was pushed yet. If you go on, the skills with
            the tag {tag} become public, and git history can&apos;t take it back.
          </p>
          <Button
            size="sm"
            className="mt-2"
            disabled={confirm.pending}
            onClick={() => void allowPublic()}
          >
            Back up to this public repository
          </Button>
        </Notice>
      )}
      <MutationStatus error={confirm.error} notice={null} />
      {backup.public === true && !backup.confirmPublic && (
        <p className="m-0 mt-1 text-sm">Anyone can read this repository.</p>
      )}
      <p className="m-0 mt-1 text-sm">
        {backup.pushed === 1 ? "1 version" : `${backup.pushed} versions`} pushed · {backup.pending}{" "}
        waiting · last push:{" "}
        {backup.lastPushedAt ? <DateTime value={backup.lastPushedAt} /> : "never"}
      </p>
      {backup.failures.length > 0 && (
        <Table caption={`Versions of ${tag} that could not be backed up`}>
          <TableHead>
            <TableRow>
              <TableHeader>Version</TableHeader>
              <TableHeader>Attempts</TableHeader>
              <TableHeader>Last error</TableHeader>
              <TableHeader>Next attempt</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {backup.failures.map((f) => (
              <TableRow key={f.registryVersionId}>
                <TableCell>
                  {f.name} {f.semver}
                </TableCell>
                <TableCell numeric>{f.attempts}</TableCell>
                <TableCell>{f.lastError}</TableCell>
                <TableCell>
                  {f.nextAttemptAt ? <DateTime value={f.nextAttemptAt} /> : "now"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
