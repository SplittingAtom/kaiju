"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  isAdminView,
  listGitConnections,
  type GitAdminConnection,
} from "../../../../lib/admin/api/team/git";
import {
  getTeamSkillBackup,
  listTeamBackupSkills,
  putTeamSkillBackup,
  removeTeamSkillBackup,
  restoreTeamBackupSkills,
  retryTeamSkillBackup,
  type TeamSkillBackup,
} from "../../../../lib/admin/api/team/skill-backup";
import {
  Button,
  Field,
  Notice,
  Section,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TextInput,
} from "../../../ui/console";
import { useTeamAccess } from "../../console-context";
import { MutationStatus } from "../../error-notice";
import { DateTime, ResourceView } from "../../parts";
import { RestoreSkills } from "../../restore-skills";
import { useMutation, useResource, type Mutation } from "../../use-resource";

/**
 * The Workspace's own skills backed up to a repository of one of its git connections (KOBE-1194),
 * for Workspace admins: where to, how it is doing, Retry now, and Turn off.
 */
export function SkillBackupSection() {
  const teamId = useTeamAccess().team.id;
  const backup = useResource(() => getTeamSkillBackup(teamId));
  const mutation = useMutation();
  return (
    <Section title="Back up to git" className="my-6">
      <p className="m-0 mb-3 max-w-2xl text-sm text-console-muted">
        Kaiju copies every approved version of this Workspace&apos;s own skills to a private
        repository. Members&apos; personal skills are not included.
      </p>
      <ResourceView state={backup.state} label="skill backup">
        {({ backup: b }) => (
          <>
            {b && (
              <BackupStatus
                teamId={teamId}
                backup={b}
                mutation={mutation}
                onChanged={backup.reload}
              />
            )}
            <BackupForm
              key={b ? `${b.connectionId}:${b.repository}:${b.branch}` : "off"}
              teamId={teamId}
              backup={b}
              mutation={mutation}
              onSaved={backup.reload}
            />
            <MutationStatus error={mutation.error} notice={mutation.notice} />
            {b && (
              <RestoreSkills
                load={() => listTeamBackupSkills(teamId)}
                restore={(names) => restoreTeamBackupSkills(teamId, names)}
              />
            )}
          </>
        )}
      </ResourceView>
    </Section>
  );
}

function BackupStatus({
  teamId,
  backup: b,
  mutation,
  onChanged,
}: {
  readonly teamId: string;
  readonly backup: TeamSkillBackup;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  async function retry() {
    const done = await mutation.run(
      () => retryTeamSkillBackup(teamId),
      () => "Trying again now.",
    );
    if (done) onChanged();
  }
  async function turnOff() {
    const done = await mutation.run(
      () => removeTeamSkillBackup(teamId),
      () => "The backup is off. What was pushed stays in the repository.",
    );
    if (done) onChanged();
  }
  return (
    <div className="mb-4">
      {b.error && (
        <Notice tone="warn">
          <p>Kaiju can&apos;t push now: {b.error}</p>
          {b.nextAttemptAt && (
            <p>
              Next attempt: <DateTime value={b.nextAttemptAt} />
            </p>
          )}
        </Notice>
      )}
      <p className="m-0 text-sm">
        Backed up to <code>{b.repository}</code>, branch <code>{b.branch}</code>, with{" "}
        {b.connectionName}.
      </p>
      <p className="m-0 mb-2 mt-1 text-sm" aria-label="Skill backup summary">
        {b.pushed} pushed · {b.pending} pending · {b.failed} failing · last push{" "}
        {b.lastPushedAt ? <DateTime value={b.lastPushedAt} /> : "never"}
      </p>
      {b.failures.length > 0 && (
        <Table caption="Versions that could not be backed up">
          <TableHead>
            <TableRow>
              <TableHeader>Version</TableHeader>
              <TableHeader>Attempts</TableHeader>
              <TableHeader>Last error</TableHeader>
              <TableHeader>Next attempt</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {b.failures.map((f) => (
              <TableRow key={`${f.skillId}:${f.version}`}>
                <TableCell>
                  {f.name} v{f.semver}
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
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onChanged}>
          Refresh
        </Button>
        {(b.error !== null || b.failed > 0) && (
          <Button size="sm" disabled={mutation.pending} onClick={() => void retry()}>
            Retry now
          </Button>
        )}
        <Button size="sm" disabled={mutation.pending} onClick={() => void turnOff()}>
          Turn off the backup
        </Button>
      </div>
    </div>
  );
}

function BackupForm(props: {
  readonly teamId: string;
  readonly backup: TeamSkillBackup | null;
  readonly mutation: Mutation;
  readonly onSaved: () => void;
}) {
  const { state } = useResource(() => listGitConnections(props.teamId));
  return (
    <ResourceView state={state} label="git connections">
      {(list) => {
        const writable = list.connections
          .filter(isAdminView)
          .filter((c) => c.accessLevel === "read_write");
        return writable.length === 0 ? (
          <p className="m-0 text-sm">
            A backup needs a git connection with Read and write access. Set one up under{" "}
            <Link href="/admin/team/git">Git</Link>.
          </p>
        ) : (
          <ConnectionForm {...props} connections={writable} />
        );
      }}
    </ResourceView>
  );
}

function ConnectionForm({
  teamId,
  backup: b,
  mutation,
  onSaved,
  connections,
}: Parameters<typeof BackupForm>[0] & { readonly connections: readonly GitAdminConnection[] }) {
  const savedName = b?.repository.split("/").pop() ?? "";
  const [connectionId, setConnectionId] = useState(
    connections.find((c) => c.id === b?.connectionId)?.id ?? connections[0]?.id ?? "",
  );
  const [repository, setRepository] = useState(savedName);
  const [branch, setBranch] = useState(b?.branch ?? "main");
  const organization = connections.find((c) => c.id === connectionId)?.organization ?? "";
  const dirty =
    connectionId !== b?.connectionId ||
    repository.trim() !== savedName ||
    branch.trim() !== b.branch;

  async function save(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const done = await mutation.run(
      () =>
        putTeamSkillBackup(teamId, {
          connectionId,
          repository: repository.trim(),
          branch: branch.trim() || "main",
        }),
      () => "Backup saved. The first push starts now.",
    );
    if (done) onSaved();
  }

  return (
    <form
      aria-label="Back up to git"
      className="flex max-w-2xl flex-col gap-3"
      onSubmit={(e) => void save(e)}
    >
      <Field label="Git connection">
        <Select value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.displayName}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label="Repository"
        required
        hint={`Its name in ${organization}, for example skills-backup. Use a private repository for the backup only.`}
      >
        <TextInput
          value={repository}
          spellCheck={false}
          onChange={(e) => setRepository(e.target.value)}
        />
      </Field>
      <Field label="Branch">
        <TextInput value={branch} spellCheck={false} onChange={(e) => setBranch(e.target.value)} />
      </Field>
      {b && dirty && (
        <p className="m-0 text-sm" role="status">
          The new place gets every version from the start. What was pushed to {b.repository} stays
          there.
        </p>
      )}
      <div>
        <Button
          type="submit"
          variant="primary"
          disabled={mutation.pending || !dirty || repository.trim() === ""}
        >
          {b ? "Change the backup" : "Start the backup"}
        </Button>
      </div>
    </form>
  );
}
