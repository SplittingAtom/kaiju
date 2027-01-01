"use client";

import { useState, type FormEvent } from "react";
import type { SkillBackupUpdate } from "@kaiju/protocol";
import { addCeilingDomain } from "../../../lib/admin/api/site/egress";
import {
  confirmPublicBackup,
  getSkillMirrorStatus,
  listCatalogBackupSkills,
  putSkillBackup,
  restoreCatalogBackupSkills,
  retrySkillMirror,
  type SkillMirrorStatus,
} from "../../../lib/admin/api/site/skill-registry";
import { fetchMyTeams, teamToActivate } from "../../../lib/teams";
import {
  Button,
  Checkbox,
  Field,
  Notice,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TextInput,
} from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { RestoreSkills } from "../restore-skills";
import { useMutation, useResource, type Mutation } from "../use-resource";

/**
 * The Catalog's backup to git (KOBE-343, SK29; set up here since KOBE-1193): the repository, its
 * write-only token, and how the backup is doing: what stops it, a warning before the first push to a
 * repository anyone can read, what is pushed, pending and failing, and Retry now.
 */
export const MISSING_TEXT: Readonly<Record<string, string>> = {
  token: "The backup has no token. Enter one that may write to the repository.",
  token_unreadable: "Kaiju can't read the stored token any more. Enter it again.",
  egress_proxy:
    "This server has no egress proxy configured, and the backup is pushed only through it (install with the Helm chart).",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

const NO_TEAM = {
  ok: false,
  error: {
    code: "no_team",
    status: 0,
    message: "Drafts live in a Workspace, and you are in none. Join one first.",
  },
} as const;

/** Drafts live in a Workspace: the one the Site admin is in. */
async function restoreHere(names: readonly string[]) {
  const my = await fetchMyTeams().catch(() => null);
  const teamId = my && (my.activeTeamId ?? teamToActivate(my, null));
  return teamId ? restoreCatalogBackupSkills(teamId, names) : NO_TEAM;
}

export function SkillBackup() {
  const { state, reload } = useResource(getSkillMirrorStatus);
  // Outside the form, which starts over on the saved setup: the notice outlives the reload.
  const mutation = useMutation();
  return (
    <Section title="Back up to git" className="my-6">
      <p className="m-0 mb-3 max-w-2xl text-sm text-console-muted">
        Kaiju copies every published version of the Catalog&apos;s skills to a git repository. It
        only adds commits, and reads skills back only when you restore them.
      </p>
      <ResourceView state={state} label="backup status">
        {(s: SkillMirrorStatus) => (
          <>
            {s.enabled && <BackupStatus status={s} mutation={mutation} onChanged={reload} />}
            <BackupForm
              key={`${s.url}:${s.branch}:${s.enabled}:${JSON.stringify(s.token)}`}
              status={s}
              mutation={mutation}
              onSaved={reload}
            />
            <MutationStatus error={mutation.error} notice={mutation.notice} />
            {s.url && <RestoreSkills load={listCatalogBackupSkills} restore={restoreHere} />}
          </>
        )}
      </ResourceView>
    </Section>
  );
}

interface PartProps {
  readonly status: SkillMirrorStatus;
  readonly mutation: Mutation;
}

function BackupStatus({
  status: s,
  mutation,
  onChanged,
}: PartProps & { readonly onChanged: () => void }) {
  const host = s.url ? new URL(s.url).hostname : "";

  async function act<T>(run: Parameters<typeof mutation.run<T>>[0], said: (r: T) => string) {
    if (await mutation.run(run, said)) onChanged();
  }

  return (
    <div className="mb-4">
      {s.missing.map((m) => (
        <Notice key={m} tone="warn">
          <p>{MISSING_TEXT[m] ?? m}</p>
        </Notice>
      ))}
      {s.url && s.hostInCeiling === false && (
        <Notice tone="warn">
          <p>{host} is not in the Site egress ceiling, so Kaiju can&apos;t reach it.</p>
          <Button
            size="sm"
            disabled={mutation.pending}
            onClick={() =>
              void act(
                () => addCeilingDomain(host, "Backup of the skill Catalog"),
                () => `${host} added to the egress ceiling.`,
              )
            }
          >
            Allow {host}
          </Button>
        </Notice>
      )}
      {s.url && s.confirmPublic && (
        <Notice tone="warn">
          <p>
            Anyone can read this repository. Nothing was pushed yet. If you go on, every published
            skill in the Catalog becomes public, and git history can&apos;t take it back.
          </p>
          <Button
            size="sm"
            disabled={mutation.pending}
            onClick={() =>
              void act(
                () => confirmPublicBackup(s.url as string),
                () => "The backup to the public repository starts now.",
              )
            }
          >
            Back up to this public repository
          </Button>
        </Notice>
      )}
      {s.public && !s.confirmPublic && (
        <p className="m-0 mb-1 text-sm">Anyone can read this repository.</p>
      )}
      <p className="text-sm" aria-label="Backup summary">
        {s.pushed} pushed · {s.pending} pending · {s.failed} failing · {s.withdrawn} withdrawn
        (blocklisted) · last push {when(s.lastPushedAt)} · branch {s.branch}{" "}
        <Button size="sm" onClick={onChanged}>
          Refresh
        </Button>
      </p>
      {s.failures.length > 0 && (
        <>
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
              {s.failures.map((f) => (
                <TableRow key={f.registryVersionId}>
                  <TableCell>
                    {f.name} v{f.semver}
                  </TableCell>
                  <TableCell numeric>{f.attempts}</TableCell>
                  <TableCell>{f.lastError}</TableCell>
                  <TableCell>{f.nextAttemptAt ? when(f.nextAttemptAt) : "now"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Button
            onClick={() =>
              void act(
                () => retrySkillMirror(),
                (r) => `Retrying ${r.versions} version${r.versions === 1 ? "" : "s"}.`,
              )
            }
            disabled={mutation.pending}
          >
            Retry now
          </Button>
        </>
      )}
    </div>
  );
}

function BackupForm({
  status: s,
  mutation,
  onSaved,
}: PartProps & { readonly onSaved: () => void }) {
  const [enabled, setEnabled] = useState(s.enabled);
  const [url, setUrl] = useState(s.url ?? "");
  const [branch, setBranch] = useState(s.branch);
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [removeToken, setRemoveToken] = useState(false);
  const stored = s.token?.from === "console" ? s.token : null;
  const typed = token.trim();
  const dropsToken = stored !== null && url.trim() !== (s.url ?? "") && typed === "";
  const dirty =
    enabled !== s.enabled ||
    url.trim() !== (s.url ?? "") ||
    branch.trim() !== s.branch ||
    typed !== "" ||
    removeToken;

  async function save(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const backup: SkillBackupUpdate = {
      enabled,
      url: url.trim(),
      branch: branch.trim() || "main",
      ...(typed !== ""
        ? { token: typed, ...(username.trim() ? { tokenUsername: username.trim() } : {}) }
        : removeToken
          ? { token: null }
          : {}),
    };
    const done = await mutation.run(
      () => putSkillBackup(backup),
      () => "Backup saved.",
    );
    if (done) onSaved();
  }

  return (
    <form
      aria-label="Back up to git"
      className="flex max-w-2xl flex-col gap-3"
      onSubmit={(e) => void save(e)}
    >
      <Checkbox
        label="Back up the Catalog to git"
        checked={enabled}
        onChange={(e) => setEnabled(e.target.checked)}
      />
      <Field
        label="Repository address (https)"
        required
        hint="Use a repository for the backup only, and a private one unless your skills may be public."
      >
        <TextInput value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
      </Field>
      <Field label="Backup branch">
        <TextInput value={branch} spellCheck={false} onChange={(e) => setBranch(e.target.value)} />
      </Field>
      <Field
        label="Token"
        hint={
          stored
            ? `A token is stored (${stored.hint}). Type a new one to replace it.`
            : s.token?.from === "helm"
              ? "The token from the Helm values is used. Type one here to use it instead."
              : "It must be allowed to write to the repository. It is stored encrypted and never shown again."
        }
      >
        <TextInput
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </Field>
      {typed !== "" && (
        <Field
          label="User name for the token"
          hint="Leave empty for GitHub. Some hosts want the account's name."
        >
          <TextInput
            value={username}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
      )}
      {stored && typed === "" && !dropsToken && (
        <Checkbox
          label="Remove the stored token"
          checked={removeToken}
          onChange={(e) => setRemoveToken(e.target.checked)}
        />
      )}
      {dropsToken && (
        <p className="m-0 text-sm" role="status">
          Saving a new address removes the stored token. Type the token for the new repository here.
        </p>
      )}
      <div>
        <Button
          type="submit"
          variant="primary"
          disabled={mutation.pending || !dirty || url.trim() === ""}
        >
          Save backup
        </Button>
      </div>
    </form>
  );
}
