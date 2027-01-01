"use client";

import { useState, type FormEvent } from "react";
import {
  SITE_SKILLS_REPO_URL,
  type SkillRepoDirection,
  type SkillRepoUpdate,
} from "@kaiju/protocol";
import { changeSkillRepo, type SkillRepoView } from "../../../lib/admin/api/site/skill-repos";
import { Button, Checkbox, Field, Section, TextInput } from "../../ui/console";
import type { Mutation } from "../use-resource";
import { DirectionChoice } from "./skill-repo-backup";

interface Draft {
  readonly url: string;
  readonly branch: string;
  readonly folder: string;
  readonly direction: SkillRepoDirection | null;
  readonly enabled: boolean;
  readonly token: string;
  readonly tokenUsername: string;
  readonly removeToken: boolean;
}

/** What the draft changed, as the server takes it; null when nothing did. */
export function changeOf(repo: SkillRepoView, d: Draft): SkillRepoUpdate | null {
  const token = d.token.trim();
  const user = d.tokenUsername.trim();
  const change: SkillRepoUpdate = {
    ...(d.url.trim() === repo.url ? {} : { url: d.url.trim() }),
    ...(d.branch.trim() === repo.branch ? {} : { branch: d.branch.trim() }),
    ...(d.direction === null || d.direction === repo.direction ? {} : { direction: d.direction }),
    // A backup is always in the folder the server sets.
    ...(d.direction === "back_up" || d.folder.trim() === repo.folder
      ? {}
      : { folder: d.folder.trim() }),
    ...(d.enabled === repo.enabled ? {} : { enabled: d.enabled }),
    ...(token !== ""
      ? { token, ...(user === "" ? {} : { tokenUsername: user }) }
      : d.removeToken
        ? { token: null }
        : {}),
  };
  return Object.keys(change).length > 0 ? change : null;
}

/**
 * Where a Skills Repo is. The Site one is KaijuSiteSkills unless an admin points it at a copy, or turns it
 * off. A token is write-only, and a new address drops the stored one (the server binds them).
 */
export function SkillRepoSettings({
  repo,
  mutation,
  onSaved,
}: {
  readonly repo: SkillRepoView;
  readonly mutation: Mutation;
  readonly onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>({
    url: repo.url,
    branch: repo.branch,
    folder: repo.folder,
    direction: repo.direction,
    enabled: repo.enabled,
    token: "",
    tokenUsername: "",
    removeToken: false,
  });
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const site = repo.kind === "site";
  const backUp = draft.direction === "back_up";
  const turned = draft.direction !== repo.direction;
  const change = changeOf(repo, draft);
  // The server sets the tag back to by hand until the new place is confirmed (KOBE-1191).
  const unconfirms =
    repo.active &&
    !turned &&
    (change?.url !== undefined || change?.branch !== undefined || change?.folder !== undefined);
  const dropsToken = repo.token !== null && change?.url !== undefined && draft.token.trim() === "";

  async function save(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!change) return;
    const done = await mutation.run(
      () => changeSkillRepo(repo.id, change),
      () => "Skills Repo settings saved.",
    );
    if (done) onSaved();
  }

  return (
    <Section
      title={repo.tag ? `Settings of ${repo.tag.name}` : "Settings"}
      level={repo.tag ? 3 : 2}
    >
      <form
        aria-label={repo.tag ? `Skills Repo settings of ${repo.tag.name}` : "Skills Repo settings"}
        className="flex max-w-2xl flex-col gap-3"
        onSubmit={(e) => void save(e)}
      >
        <Checkbox
          label={
            site
              ? "Look for skill updates in this repository"
              : backUp
                ? "Back up to this repository"
                : "Look for changes in this repository"
          }
          checked={draft.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
        {draft.direction !== null && (
          <DirectionChoice
            name={`direction-${repo.id}`}
            value={draft.direction}
            onChange={(direction) => set({ direction })}
          />
        )}
        {turned && (
          <p className="m-0 text-sm" role="status">
            {backUp
              ? "After you save, you set the tag by hand, its skills become ordinary Catalog skills, and Kaiju pushes them to the repository. Updates waiting for approval go."
              : "After you save, Kaiju reads the repository and shows which skills would lose the tag. The tag changes only when you confirm."}
          </p>
        )}
        <Field
          label="Address (https)"
          required
          hint={
            draft.url.trim() === SITE_SKILLS_REPO_URL
              ? "Kaiju's public repository. Change it to use your own copy."
              : backUp
                ? "Use a repository for this only. A new address gets everything from the start."
                : "Skills are instructions and scripts agents follow: use a repository only people you trust can change."
          }
        >
          <TextInput
            value={draft.url}
            spellCheck={false}
            onChange={(e) => set({ url: e.target.value })}
          />
        </Field>
        {site && draft.url.trim() !== SITE_SKILLS_REPO_URL && (
          <div>
            <Button size="sm" onClick={() => set({ url: SITE_SKILLS_REPO_URL })}>
              Use Kaiju&apos;s public repository
            </Button>
          </div>
        )}
        <Field label="Branch" required>
          <TextInput
            value={draft.branch}
            spellCheck={false}
            onChange={(e) => set({ branch: e.target.value })}
          />
        </Field>
        {!backUp && (
          <Field
            label="Folder"
            hint="The folder that holds one folder per skill; empty for the top."
          >
            <TextInput
              value={draft.folder}
              spellCheck={false}
              onChange={(e) => set({ folder: e.target.value })}
            />
          </Field>
        )}
        <Field
          label="Token"
          hint={
            repo.token
              ? `A token is stored (${repo.token.hint}). Type a new one to replace it.`
              : backUp
                ? "A token that may write to the repository. It is stored encrypted and never shown again."
                : "Only for a private repository: a token that may read it. It is stored encrypted and never shown again."
          }
        >
          <TextInput
            type="password"
            autoComplete="off"
            value={draft.token}
            onChange={(e) => set({ token: e.target.value })}
          />
        </Field>
        {draft.token.trim() !== "" && (
          <Field
            label="User name for the token"
            hint="Leave empty for GitHub. Some hosts want the account's name."
          >
            <TextInput
              value={draft.tokenUsername}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => set({ tokenUsername: e.target.value })}
            />
          </Field>
        )}
        {repo.token && draft.token.trim() === "" && !dropsToken && (
          <Checkbox
            label="Remove the stored token"
            checked={draft.removeToken}
            onChange={(e) => set({ removeToken: e.target.checked })}
          />
        )}
        {dropsToken && (
          <p className="m-0 text-sm" role="status">
            Saving a new address removes the stored token. Type one here if the new repository needs
            it.
          </p>
        )}
        {unconfirms && (
          <p className="m-0 text-sm" role="status">
            After this change the tag is set by hand until you confirm what the repository has
            there.
          </p>
        )}
        <div>
          <Button type="submit" variant="primary" disabled={mutation.pending || !change}>
            Save
          </Button>
        </div>
      </form>
    </Section>
  );
}
