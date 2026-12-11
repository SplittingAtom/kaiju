"use client";

import Link from "next/link";
import { useMemo } from "react";
import { lintSkill } from "../../../lib/skills/lint";
import { SKILL_MD, splitSkillMd } from "../../../lib/skills/skill-md";
import { useTeamAccess } from "../../admin/console-context";
import { Button, type useConfirm } from "../../ui/console";
import { DraftSettings } from "../draft-editor-page";
import { LintPanel, ScanPanel } from "../feedback";
import { TriggerTest } from "./trigger-test";
import type { DraftEditor } from "../use-draft-editor";

const NO_SCRIPTS: readonly string[] = [];

/**
 * Overview (KOBE-963, spec §6.3): the skill's name and description (the description decides when
 * the skill is used) with its trigger test (KOBE-964), its status, lint and the scan preview; the author's sharing switch and
 * Delete. Name and description are edited in SKILL.md (Files).
 */
export function BuilderOverview({
  editor,
  confirm,
  onEditFiles,
  onDeleted,
}: {
  readonly editor: DraftEditor;
  readonly confirm: ReturnType<typeof useConfirm>[0];
  readonly onEditFiles: () => void;
  readonly onDeleted: () => void;
}) {
  const access = useTeamAccess();
  const { draft, files, texts, scan } = editor;
  const skillMd = texts[SKILL_MD] ?? "";
  const parts = useMemo(() => splitSkillMd(skillMd), [skillMd]);
  const scripts =
    scan.status === "ready"
      ? scan.scan.scripts
      : scan.status === "idle"
        ? NO_SCRIPTS
        : (scan.last?.scripts ?? NO_SCRIPTS);
  const paths = useMemo(() => files.map((f) => f.path), [files]);
  const lint = useMemo(() => lintSkill({ skillMd, paths, scripts }), [skillMd, paths, scripts]);
  const sharing = draft.mine
    ? draft.shared
      ? "Shared with the team's Contributors and Team admins."
      : "Private to you."
    : "Shared with you by its author.";
  return (
    <section aria-label="Overview" className="flex flex-col gap-3">
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="font-semibold">Name</dt>
        <dd className="m-0">{parts.ok && parts.value.name ? parts.value.name : draft.name}</dd>
        <dt className="font-semibold">Description</dt>
        <dd className="m-0">
          {parts.ok && parts.value.description ? (
            parts.value.description
          ) : (
            <span className="text-console-muted">None yet: it says when to use the skill.</span>
          )}
        </dd>
        <dt className="font-semibold">Status</dt>
        <dd className="m-0">
          {sharing} {files.length} {files.length === 1 ? "file" : "files"},{" "}
          {draft.sizeBytes.toLocaleString()} bytes.
        </dd>
      </dl>
      <div>
        <Button size="sm" onClick={onEditFiles}>
          Edit SKILL.md
        </Button>
      </div>
      <TriggerTest editor={editor} />
      <LintPanel items={lint} />
      <ScanPanel state={scan} />
      {draft.mine && (
        <DraftSettings
          editor={editor}
          teamId={access.team.id}
          confirm={confirm}
          onDeleted={onDeleted}
        />
      )}
      <p className="m-0 text-sm text-console-muted">
        Saved versions are shared, reviewed and promoted on the{" "}
        <Link href="/me/skills">Skills</Link> page, as before.
      </p>
    </section>
  );
}
