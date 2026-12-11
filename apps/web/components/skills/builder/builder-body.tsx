"use client";

import { useRef, useState } from "react";
import type { SkillSaved } from "../../../lib/admin/api/team/skills";
import type { Destination } from "../../../lib/skills/drafts-api";
import { useTeamAccess } from "../../admin/console-context";
import { useOpenPanel } from "../../shell/panel-close";
import {
  Button,
  Notice,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useConfirm,
} from "../../ui/console";
import { draftHref } from "../draft-href";
import { DraftNotices } from "../draft-notices";
import { SaveVersionDialog } from "../save-version-dialog";
import type { DraftEditor } from "../use-draft-editor";
import { AgentChangeNotice } from "./agent-change-notice";
import type { Ask } from "./ask-kaiju";
import { BuilderEvals } from "./builder-evals";
import { BuilderFiles } from "./builder-files";
import { BuilderHistory } from "./builder-history";
import { BuilderOverview } from "./builder-overview";
import { BuilderTest } from "./builder-test";
import { SectionBoundary } from "./section-boundary";

export const BUILDER_SECTIONS = ["overview", "files", "test", "evals", "history"] as const;
export type BuilderSection = (typeof BUILDER_SECTIONS)[number];

const LABELS: Readonly<Record<BuilderSection, string>> = {
  overview: "Overview",
  files: "Files",
  test: "Test",
  evals: "Evals",
  history: "History",
};

/** Save version's rights, as on the Workbench page: team versions go through review (SB-15). */
export function saveRights(editor: DraftEditor, permissions: readonly string[]) {
  const canTeam = permissions.includes("team.skills.publish");
  const canPersonal = editor.draft.mine && permissions.includes("team.personal.create");
  return { canTeam, canPersonal };
}

/**
 * The builder's content (KOBE-963, spec §6.3): the draft's name and where its edits stand, what
 * the agent last changed (with Undo), then Overview, Files, Test, Evals and History. A section is
 * mounted the first time it is shown and then kept (hidden), so a test chat or an eval's progress
 * survives a trip to another. Leaving Files writes pending edits. A section that fails shows its
 * error in its own tab (KOBE-982).
 */
export function BuilderBody({
  editor,
  titleId,
  onClose,
  ask,
}: {
  readonly editor: DraftEditor;
  readonly titleId: string;
  readonly onClose: () => void;
  /** The conversation's composer (KOBE-964); absent: no select-and-ask or improve. */
  readonly ask?: Ask | undefined;
}) {
  const access = useTeamAccess();
  const { draft } = editor;
  const [section, setSection] = useState<BuilderSection>("overview");
  const [visited, setVisited] = useState<ReadonlySet<BuilderSection>>(() => new Set(["overview"]));
  const [shownRev, setShownRev] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [savedSeq, setSavedSeq] = useState(0);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [confirm, confirmDialog] = useConfirm();
  const openPanel = useOpenPanel();
  const { canTeam, canPersonal } = saveRights(editor, access.permissions);

  const show = (next: BuilderSection) => {
    if (next === section) return;
    if (section === "files") void editor.flush();
    setSection(next);
    setVisited((prev) => (prev.has(next) ? prev : new Set([...prev, next])));
  };
  const showRevision = (rev: number) => {
    setShownRev(rev);
    show("history");
  };
  const saved = (data: SkillSaved, destination: Destination) => {
    setSaving(false);
    setSavedSeq((n) => n + 1);
    setNotice(
      destination === "team"
        ? `Saved ${data.skill.slug} ${data.version.semver} to ${access.team.name}. It waits for a Team admin's review.`
        : `Saved ${data.skill.slug} ${data.version.semver} as your personal skill.`,
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3" data-skill-builder>
      <header className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id={titleId} className="m-0 min-w-0 flex-1 truncate text-base font-semibold">
          {draft.name}
        </h2>
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            await editor.flush();
            openPanel?.(draftHref(draft.id));
          }}
          disabled={openPanel === null}
        >
          Open in Workbench
        </Button>
        <Button
          ref={saveButton}
          size="sm"
          variant="primary"
          onClick={() => setSaving(true)}
          disabled={!canTeam && !canPersonal}
        >
          Save version
        </Button>
      </header>
      <p className="m-0 mb-1 text-sm text-console-muted">
        {draft.mine ? "Your draft" : "A draft shared with you"} · revision {draft.rev}. Nothing
        ships until you save a version.
      </p>
      <DraftNotices editor={editor} viewerId={access.user.id} />
      <AgentChangeNotice editor={editor} viewerId={access.user.id} onShow={showRevision} />
      {notice && (
        <Notice tone="success">
          <p>{notice}</p>
        </Notice>
      )}
      <Tabs value={section} onValueChange={(v) => show(v as BuilderSection)} className="mt-2">
        <TabsList label="Skill builder">
          {BUILDER_SECTIONS.map((s) => (
            <TabsTrigger key={s} value={s} className="px-2 text-sm">
              {LABELS[s]}
            </TabsTrigger>
          ))}
        </TabsList>
        {BUILDER_SECTIONS.map((s) =>
          visited.has(s) ? (
            <TabsContent key={s} value={s} forceMount hidden={s !== section} className="min-w-0">
              <SectionBoundary label={LABELS[s]} resetKey={draft.id}>
                {s === "overview" ? (
                  <BuilderOverview
                    editor={editor}
                    confirm={confirm}
                    onEditFiles={() => show("files")}
                    onDeleted={onClose}
                  />
                ) : s === "files" ? (
                  <BuilderFiles editor={editor} confirm={confirm} ask={ask} />
                ) : s === "test" ? (
                  <BuilderTest editor={editor} />
                ) : s === "evals" ? (
                  <BuilderEvals
                    editor={editor}
                    active={s === section}
                    refresh={savedSeq}
                    ask={ask}
                  />
                ) : (
                  <BuilderHistory editor={editor} shownRev={shownRev} onShowRev={setShownRev} />
                )}
              </SectionBoundary>
            </TabsContent>
          ) : null,
        )}
      </Tabs>
      <SaveVersionDialog
        open={saving}
        onOpenChange={setSaving}
        teamId={access.team.id}
        teamName={access.team.name}
        draft={draft}
        canTeam={canTeam}
        canPersonal={canPersonal}
        flush={editor.flush}
        onSaved={saved}
        returnFocus={() => saveButton.current}
      />
      {confirmDialog}
    </div>
  );
}
