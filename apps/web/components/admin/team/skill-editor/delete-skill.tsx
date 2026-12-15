"use client";

import type { ReactNode } from "react";
import {
  deleteSkill,
  getSkillDeletePreview,
  type DefaultSkillInstalled,
  type SkillAccess,
  type SkillDeletePreview,
} from "../../../../lib/admin/api/team/skills";
import { useConfirm } from "../../../ui/console";
import type { Mutation } from "../../use-resource";

const ACCESS: Readonly<Record<SkillAccess, string>> = {
  available: "Available: members who turned it on get it",
  default_on: "On by default: agents load it unless a member turned it off",
  required: "Required: every run in the Workspace loads it",
  hidden: "Hidden: only agents that name it get it",
};

const PROMOTION_OPEN =
  "A promotion of this skill to the Site Catalog is open: wait for its decision, or withdraw it, before deleting.";

const freed = (d: DefaultSkillInstalled | null | undefined) =>
  d ? ` The Default Catalog skill ${d.name} ${d.semver} is installed in its place.` : "";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function membersLine(p: SkillDeletePreview): string {
  if (p.membersOn + p.membersOff === 0) return "No member turned it on or off.";
  const parts = [
    p.membersOn > 0 ? `${plural(p.membersOn, "member", "members")} turned it on` : null,
    p.membersOff > 0 ? `${plural(p.membersOff, "member", "members")} turned it off` : null,
  ].filter(Boolean);
  return `${parts.join(", ")}; their choices are dropped.`;
}

function agentsLine(p: SkillDeletePreview): string {
  if (p.agents.length === 0) return "No agent uses it.";
  const names = p.agents
    .map((a) => (a.via === null && a.inDraft ? `${a.name} (draft)` : a.name))
    .join(", ");
  return `Used by ${names}. Agents that name it get nothing by that name, or a new skill that takes it.`;
}

/** The confirmation's body: the skill, its versions and who uses it (KOBE-992). */
export function DeleteSummary({ preview }: { readonly preview: SkillDeletePreview }) {
  const versions = preview.versions.length;
  return (
    <>
      <span className="block">
        {versions === 0
          ? "It has no saved version."
          : `${plural(versions, "version", "versions")} (${preview.versions.join(", ")}): kept for history, never loaded again.`}
      </span>
      <span className="mt-1 block">
        {preview.archived ? "Archived." : `${ACCESS[preview.access]}.`} {membersLine(preview)}
      </span>
      <span className="mt-1 block">{agentsLine(preview)}</span>
      <span className="mt-1 block">
        Its name is free at once for a new skill. You can restore it, archived, for 30 days while no
        other skill has its name.
      </span>
    </>
  );
}

/**
 * Delete skill (KOBE-992) for the skills list and the skill page: fetches what the confirmation
 * names, refuses at once while a promotion is open, asks, then deletes. Resolves true once
 * deleted; outcomes and refusals go to `mutation`.
 */
export function useDeleteSkill(
  teamId: string,
  mutation: Mutation,
): readonly [
  (
    skill: { readonly id: string; readonly slug: string },
    trigger: HTMLElement | null,
  ) => Promise<boolean>,
  ReactNode,
] {
  const [confirm, dialog] = useConfirm();
  async function ask(
    skill: { readonly id: string; readonly slug: string },
    trigger: HTMLElement | null,
  ): Promise<boolean> {
    let preview: SkillDeletePreview | null = null;
    const loaded = await mutation.run(
      () => getSkillDeletePreview(teamId, skill.id),
      (p) => {
        preview = p;
        return null;
      },
    );
    const p = preview as SkillDeletePreview | null;
    if (!loaded || !p) return false;
    if (p.promotionOpen) {
      await mutation.run(async () => ({
        ok: false as const,
        error: { status: 409, code: "promotion_open", message: PROMOTION_OPEN },
      }));
      return false;
    }
    const yes = await confirm(
      {
        title: `Delete ${skill.slug}?`,
        description: <DeleteSummary preview={p} />,
        confirmLabel: "Delete skill",
      },
      trigger,
    );
    if (!yes) return false;
    return mutation.run(
      () => deleteSkill(teamId, skill.id),
      (d) =>
        `Deleted ${skill.slug}. Restore it within 30 days under Recently deleted.${freed(d.defaultSkillInstalled)}`,
    );
  }
  return [ask, dialog] as const;
}
