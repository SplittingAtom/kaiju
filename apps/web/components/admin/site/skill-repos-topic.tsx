"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { SKILL_REPO_FOLDER, type SkillRepoDirection, type TopicRepoChanges } from "@kaiju/protocol";
import {
  activateTopicRepo,
  addTopicRepo,
  checkSkillRepo,
  getTagChanges,
  removeTopicRepo,
  type SkillRepoView,
} from "../../../lib/admin/api/site/skill-repos";
import { listCatalogTags, type CatalogTag } from "../../../lib/admin/api/site/skill-tags";
import {
  Badge,
  Button,
  Field,
  Notice,
  Section,
  Select,
  TextInput,
  eventTrigger,
  useConfirm,
} from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource, type Mutation } from "../use-resource";
import { DirectionChoice, TopicBackup } from "./skill-repo-backup";
import { SkillRepoSettings } from "./skill-repo-settings";
import { SkillRepoSkills } from "./skill-repo-skills";
import { RepoFacts, RepoProblem } from "./skill-repo-status";

/**
 * Topic tags that get their skills from a repository (KOBE-1191). A new address is read first; the
 * page then shows which skills lose the tag, and only a confirmation lets the repository decide.
 * Or the other way: the tag's skills are backed up to the repository (KOBE-1197).
 */
export function TopicSkillRepos({
  repos,
  available,
  onChanged,
}: {
  readonly repos: readonly SkillRepoView[];
  readonly available: boolean;
  readonly onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  // Here, not in the parts: adding, saving and removing each take their part off the page.
  const mutation = useMutation();
  return (
    <>
      <Section
        title="Topic tags with a repository"
        description="A topic tag can get its skills from a git repository, which then decides which skills have the tag. Or you set the tag by hand, and Kaiju backs its skills up to the repository."
        actions={
          <Button
            aria-expanded={adding}
            disabled={!available}
            onClick={() => {
              mutation.clear();
              setAdding(!adding);
            }}
          >
            Add a repository
          </Button>
        }
      >
        {repos.length === 0 && !adding && (
          <p className="m-0 text-sm text-console-muted">
            No topic tag has a repository. Tags are set by hand in{" "}
            <Link href="/admin/site/skill-tags">Skill tags</Link>.
          </p>
        )}
        {adding && (
          <AddTopicRepoForm
            taken={repos.flatMap((r) => (r.tag ? [r.tag.id] : []))}
            mutation={mutation}
            onAdded={() => {
              setAdding(false);
              onChanged();
            }}
          />
        )}
        <MutationStatus error={mutation.error} notice={mutation.notice} />
      </Section>
      {repos.map((repo) => (
        <TopicSkillRepo
          key={repo.id}
          repo={repo}
          available={available}
          mutation={mutation}
          onChanged={onChanged}
        />
      ))}
    </>
  );
}

function AddTopicRepoForm({
  taken,
  mutation,
  onAdded,
}: {
  readonly taken: readonly string[];
  readonly mutation: Mutation;
  readonly onAdded: () => void;
}) {
  const { state } = useResource(() => listCatalogTags());
  return (
    <ResourceView state={state} label="topic tags">
      {(tags) => {
        const free = tags.filter(
          (t) => t.kind === "topic" && t.status === "active" && !taken.includes(t.id),
        );
        return free.length === 0 ? (
          <p className="m-0">
            Every topic tag has a repository, or there are none. Add a tag in{" "}
            <Link href="/admin/site/skill-tags">Skill tags</Link> first.
          </p>
        ) : (
          <AddForm tags={free} mutation={mutation} onAdded={onAdded} />
        );
      }}
    </ResourceView>
  );
}

function AddForm({
  tags,
  mutation,
  onAdded,
}: {
  readonly tags: readonly CatalogTag[];
  readonly mutation: Mutation;
  readonly onAdded: () => void;
}) {
  const [draft, setDraft] = useState({
    tagId: tags[0]?.id ?? "",
    direction: "get" as SkillRepoDirection,
    url: "",
    branch: "main",
    folder: "skills",
    token: "",
    tokenUsername: "",
  });
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }));
  const backUp = draft.direction === "back_up";
  const token = draft.token.trim();
  const user = draft.tokenUsername.trim();

  async function add(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const done = await mutation.run(
      () =>
        addTopicRepo({
          tagId: draft.tagId,
          direction: draft.direction,
          url: draft.url.trim(),
          branch: draft.branch.trim(),
          folder: backUp ? SKILL_REPO_FOLDER : draft.folder.trim(),
          ...(token === "" ? {} : { token, ...(user === "" ? {} : { tokenUsername: user }) }),
        }),
      () =>
        backUp
          ? "Repository added. Kaiju pushes the tag's skills to it now."
          : "Repository added. Kaiju reads it now; the tag changes only when you confirm.",
    );
    if (done) onAdded();
  }

  return (
    <form
      aria-label="Add a repository to a topic tag"
      className="flex max-w-2xl flex-col gap-3"
      onSubmit={(e) => void add(e)}
    >
      <Field label="Topic tag" required>
        <Select value={draft.tagId} onChange={(e) => set({ tagId: e.target.value })}>
          {tags.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      <DirectionChoice
        name="new-repo-direction"
        value={draft.direction}
        onChange={(direction) => set({ direction })}
      />
      <Field
        label="Address (https)"
        required
        hint={
          backUp
            ? "Use a repository for this only, best a new and empty one."
            : "Skills are instructions and scripts agents follow: use a repository only people you trust can change."
        }
      >
        <TextInput
          value={draft.url}
          required
          spellCheck={false}
          onChange={(e) => set({ url: e.target.value })}
        />
      </Field>
      <Field label="Branch" required>
        <TextInput
          value={draft.branch}
          required
          spellCheck={false}
          onChange={(e) => set({ branch: e.target.value })}
        />
      </Field>
      {!backUp && (
        <Field label="Folder" hint="The folder that holds one folder per skill; empty for the top.">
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
          backUp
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
      {token !== "" && (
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
      <div>
        <Button
          type="submit"
          variant="primary"
          disabled={mutation.pending || draft.url.trim() === ""}
        >
          {backUp ? "Add and back up" : "Add and read it"}
        </Button>
      </div>
    </form>
  );
}

function TopicSkillRepo({
  repo,
  available,
  mutation,
  onChanged,
}: {
  readonly repo: SkillRepoView;
  readonly available: boolean;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const check = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [open, setOpen] = useState(false);
  const tag = repo.tag?.name ?? "";
  const backUp = repo.direction === "back_up";

  async function checkNow(): Promise<void> {
    if (await check.run(() => checkSkillRepo(repo.id))) onChanged();
  }

  async function remove(trigger: HTMLElement | null): Promise<void> {
    const yes = await confirm(
      {
        title: `Remove the repository of ${tag}?`,
        description: backUp
          ? `Kaiju stops backing the skills of ${tag} up. The skills keep the tag, and what was pushed stays in the repository.`
          : `The skills that have ${tag} keep it, and you set the tag by hand again. Their updates no longer come from the repository. Nothing in the repository changes.`,
        confirmLabel: "Remove",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => removeTopicRepo(repo.id),
      () =>
        backUp
          ? `Removed the repository of ${tag}. Its skills are no longer backed up.`
          : `Removed the repository of ${tag}. The tag is set by hand again.`,
    );
    if (done) onChanged();
  }

  return (
    <Section
      title={tag}
      actions={
        <>
          <Button
            disabled={check.pending || repo.checking || !repo.enabled || !available}
            onClick={() => void checkNow()}
          >
            {backUp
              ? repo.checking
                ? "Backing up…"
                : "Back up now"
              : repo.checking
                ? "Checking…"
                : "Check now"}
            <span className="sr-only"> for {tag}</span>
          </Button>
          <Button aria-expanded={open} onClick={() => setOpen(!open)}>
            Settings<span className="sr-only"> of {tag}</span>
          </Button>
          <Button
            variant="ghost"
            disabled={mutation.pending}
            onClick={(e) => void remove(eventTrigger(e))}
          >
            Remove<span className="sr-only"> the repository of {tag}</span>
          </Button>
        </>
      }
    >
      <p className="m-0 mb-1">
        {backUp ? (
          <Badge tone="accent">Backed up to the repository; you set the tag by hand</Badge>
        ) : repo.active ? (
          <Badge tone="accent">The repository decides the tag</Badge>
        ) : (
          <Badge tone="attention">Not confirmed: the tag is still set by hand</Badge>
        )}
      </p>
      <RepoFacts repo={repo} />
      <MutationStatus error={check.error} notice={null} />
      <RepoProblem repo={repo} onAllowed={() => void checkNow()} />
      {backUp && <TopicBackup repo={repo} onChanged={onChanged} />}
      {!backUp && !repo.active && repo.commit && !repo.error && !repo.checking && (
        <ConfirmTag
          key={`${repo.commit} ${repo.lastCheckedAt ?? ""}`}
          repo={repo}
          mutation={mutation}
          onChanged={onChanged}
        />
      )}
      {repo.skills.length > 0 && <SkillRepoSkills repo={repo} onUpdated={onChanged} />}
      {open && (
        <SkillRepoSettings
          key={`${repo.url} ${repo.branch} ${repo.folder} ${repo.direction} ${repo.enabled} ${repo.token?.hint ?? ""}`}
          repo={repo}
          mutation={mutation}
          onSaved={onChanged}
        />
      )}
      {confirmDialog}
    </Section>
  );
}

const count = (n: number) => (n === 1 ? "1 skill" : `${n} skills`);

/** What the repository changes on the tag, and the confirmation (ac-2). */
function ConfirmTag({
  repo,
  mutation,
  onChanged,
}: {
  readonly repo: SkillRepoView;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const { state, reload } = useResource(() => getTagChanges(repo.id));
  const [confirm, confirmDialog] = useConfirm();
  const tag = repo.tag?.name ?? "";

  async function activate(changes: TopicRepoChanges, trigger: HTMLElement | null): Promise<void> {
    const { commit, lose } = changes;
    if (commit === null) return;
    const yes = await confirm(
      {
        title: `Let the repository decide ${tag}?`,
        description:
          lose.length === 0
            ? `No skill loses the tag. From now on nobody can add or remove ${tag} by hand.`
            : `${count(lose.length)} will lose the tag: ${lose.map((s) => s.name).join(", ")}. They stay in the Catalog and keep working. From now on nobody can add or remove ${tag} by hand.`,
        confirmLabel: "Let the repository decide",
        tone: "primary",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => activateTopicRepo(repo.id, { commit, lose: lose.map((s) => s.id) }),
      () => `The repository now decides which skills have ${tag}.`,
    );
    if (done) onChanged();
    else reload();
  }

  return (
    <ResourceView state={state} label="what changes">
      {(changes) => (
        <Notice tone="info">
          <p>
            Kaiju has read the repository. Confirm, and it decides which skills have the tag {tag}.
          </p>
          <SkillNames label="Lose the tag, and stay in the Catalog" skills={changes.lose} />
          <SkillNames label="Keep the tag" skills={changes.keep} />
          <SkillNames label="Get the tag back" skills={changes.gain} />
          {changes.lose.length === 0 && <p>No skill loses the tag.</p>}
          <Button
            size="sm"
            className="mt-2"
            disabled={mutation.pending || changes.commit === null}
            onClick={(e) => void activate(changes, eventTrigger(e))}
          >
            Let the repository decide…
          </Button>
          {confirmDialog}
        </Notice>
      )}
    </ResourceView>
  );
}

function SkillNames({
  label,
  skills,
}: {
  readonly label: string;
  readonly skills: readonly { readonly name: string }[];
}) {
  if (skills.length === 0) return null;
  return (
    <p>
      <strong>
        {label} ({skills.length}):
      </strong>{" "}
      {skills.map((s) => s.name).join(", ")}
    </p>
  );
}
