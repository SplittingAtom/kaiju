"use client";

import { useState, type FormEvent } from "react";
import {
  archiveSkill,
  getSkillLifecycle,
  renameSkill,
  replaceWithCatalog,
  unarchiveSkill,
  type DefaultSkillInstalled,
  type SkillSummary,
} from "../../../../lib/admin/api/team/skills";
import {
  Button,
  Field,
  Notice,
  Section,
  TextInput,
  eventTrigger,
  useConfirm,
} from "../../../ui/console";
import { useTeamAccess } from "../../console-context";
import { useNavigate } from "../../../shell/use-navigate";
import { useDeleteSkill } from "./delete-skill";
import { MutationStatus } from "../../error-notice";
import { useMutation, useResource } from "../../use-resource";

const NAME = "^[a-z0-9]([a-z0-9\\-]{0,62}[a-z0-9])?$";

const freed = (d: DefaultSkillInstalled | null | undefined) =>
  d ? ` The Default Catalog skill ${d.name} ${d.semver} is installed in its place.` : "";

/**
 * A team skill's lifecycle (KOBE-996), Workspace admins only: Archive (hidden from new use; agents
 * pinned to a version keep it), Unarchive, Rename, and, once a promotion of the skill is approved,
 * Replace the team copy with the Catalog version. Archiving or renaming frees the name, so a
 * Default-tagged Catalog skill of that name installs here. Delete skill (KOBE-992) retires it:
 * restorable for 30 days from the skills list. Outcomes show in this section.
 */
export function SkillLifecycle({
  skill,
  onChanged,
}: {
  readonly skill: SkillSummary;
  readonly onChanged: () => void;
}) {
  const teamId = useTeamAccess().team.id;
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [askDelete, deleteDialog] = useDeleteSkill(teamId, mutation);
  const navigate = useNavigate();
  const [name, setName] = useState(skill.slug);
  const archived = Boolean(skill.archivedAt);
  const view = useResource(() => getSkillLifecycle(teamId, skill.id));
  const changed = () => {
    view.reload();
    onChanged();
  };
  const ready = view.state.status === "ready" ? view.state.data : null;
  const taker = ready?.freedNameDefault ?? null;
  // Agents that name the skill get the Catalog one once the name is free (KOBE-996 review).
  const takerNote = taker
    ? ` A Catalog skill named ${taker.name} (${taker.semver}) will be installed in its place for agents that name ${taker.name}.`
    : "";

  async function archive(trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Archive ${skill.slug}?`,
        description: `Members and agents can't add it any more and runs that don't pin a version stop loading it. You can unarchive it.${takerNote}`,
        confirmLabel: "Archive",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => archiveSkill(teamId, skill.id),
      (d) => `Archived.${freed(d.defaultSkillInstalled)}`,
    );
    if (done) changed();
  }

  async function unarchive() {
    if (
      await mutation.run(
        () => unarchiveSkill(teamId, skill.id),
        () => "Unarchived.",
      )
    ) {
      changed();
    }
  }

  async function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const next = name.trim();
    if (taker) {
      const submitter = (e.nativeEvent as SubmitEvent).submitter;
      const yes = await confirm(
        {
          title: `Rename ${skill.slug} to ${next}?`,
          description: `Agents that name ${skill.slug} stop getting this skill.${takerNote}`,
          confirmLabel: "Rename",
          tone: "primary",
        },
        submitter instanceof HTMLElement ? submitter : null,
      );
      if (!yes) return;
    }
    const done = await mutation.run(
      () => renameSkill(teamId, skill.id, next),
      (d) => `Renamed to ${d.skill.slug}.${freed(d.defaultSkillInstalled)}`,
    );
    if (done) changed();
  }

  async function replace(trigger: HTMLElement | null, catalog: { name: string; semver: string }) {
    const yes = await confirm(
      {
        title: `Replace ${skill.slug} with the Catalog's ${catalog.name} ${catalog.semver}?`,
        description:
          "The team copy is archived (if it isn't yet) and the Catalog skill is installed with the same access, tracking its latest version.",
        confirmLabel: "Replace",
        tone: "primary",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => replaceWithCatalog(teamId, skill.id),
      (d) =>
        `Replaced: the Catalog's ${d.install.name} ${d.install.semver} is installed, tracking the latest; the team copy is archived.`,
    );
    if (done) changed();
  }

  async function remove(trigger: HTMLElement | null) {
    // Back to the list, where Recently deleted offers Restore.
    if (await askDelete(skill, trigger)) navigate("/admin/team/skills");
  }

  const catalog = ready?.catalogCopy ?? null;
  return (
    <Section
      title="Archive or rename"
      description="Archive takes the skill out of use and frees its name; agents that pin a version keep it. Rename changes the name agents and members use: agents that named the old one stop getting it. Delete skill retires it for every agent; you can restore it for 30 days."
    >
      {catalog && (
        <Notice tone="info" role="status">
          <p>
            {skill.slug} is in the Site Catalog as {catalog.name} {catalog.semver}. Replace the team
            copy to run the reviewed Catalog version here, with the same access.
          </p>
          <p className="mt-2">
            <Button
              variant="primary"
              disabled={mutation.pending}
              onClick={(e) => void replace(eventTrigger(e), catalog)}
            >
              Replace the team copy with the Catalog version
            </Button>
          </p>
        </Notice>
      )}
      {archived && <p>Archived: members and agents can&apos;t add it.</p>}
      <form onSubmit={(e) => void rename(e)} aria-label="Rename the skill">
        <Field label="New name" hint="Lowercase letters, digits and hyphens.">
          <TextInput
            required
            value={name}
            pattern={NAME}
            maxLength={64}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="submit" disabled={mutation.pending || name.trim() === skill.slug}>
            Rename
          </Button>
          {archived ? (
            <Button disabled={mutation.pending} onClick={() => void unarchive()}>
              Unarchive
            </Button>
          ) : (
            <Button
              variant="danger"
              disabled={mutation.pending}
              onClick={(e) => void archive(eventTrigger(e))}
            >
              Archive
            </Button>
          )}
          <Button
            variant="danger"
            disabled={mutation.pending}
            onClick={(e) => void remove(eventTrigger(e))}
          >
            Delete skill
          </Button>
        </div>
      </form>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      {confirmDialog}
      {deleteDialog}
    </Section>
  );
}
