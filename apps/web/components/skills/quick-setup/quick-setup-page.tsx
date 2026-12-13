"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import type { Column } from "../../../lib/skills/quick-setup-api";
import { deriveColumns } from "../../../lib/skills/quick-setup-staging";
import { Button, ConfirmDialog, Notice, PageHeader, Select } from "../../ui/console";
import { QuickSetupColumn } from "./column";
import { COLUMN_LABELS } from "./labels";
import { SaveDialog } from "./save-dialog";
import type { TileActions, TileDrag } from "./tile";
import { useQuickSetup } from "./use-quick-setup";

const SETTINGS_HREF = "/admin/site/settings";

/**
 * Skills › QuickSetup (KOBE-993): Catalog | Team | Mine side by side. Drag copies, Alt-drag moves,
 * the tile menu does the same from the keyboard; nothing happens until Save is confirmed.
 */
export function QuickSetupPage() {
  const qs = useQuickSetup();
  const [drag, setDrag] = useState<TileDrag | null>(null);
  const [saving, setSaving] = useState(false);
  const [ask, setAsk] = useState<{
    drag: TileDrag;
    to: Column;
    mode: "copy" | "move";
  } | null>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const { staging, dispatch, teamId } = qs;
  const columns = useMemo(
    () => (qs.columns ? deriveColumns(qs.columns, staging.changes) : null),
    [qs.columns, staging.changes],
  );

  const header = (
    <PageHeader
      back={<Link href="/me/skills">All skills</Link>}
      title="QuickSetup"
      description="Copy, move and remove skills between the Catalog, a Workspace and your own skills. Nothing changes until you Save."
    />
  );

  if (qs.phase === "loading")
    return (
      <>
        {header}
        <p role="status">Loading…</p>
      </>
    );
  if (qs.phase === "off") {
    return (
      <>
        {header}
        <Notice tone="warn">
          Setup mode is off. A Site admin can turn it on in{" "}
          <Link href={SETTINGS_HREF}>Site console → Settings</Link>.
        </Notice>
      </>
    );
  }
  if (qs.phase === "forbidden") {
    return (
      <>
        {header}
        <Notice tone="error">QuickSetup is for Site admins.</Notice>
      </>
    );
  }
  if (qs.phase === "error") {
    return (
      <>
        {header}
        <Notice tone="error">{qs.error?.message ?? "Something went wrong."}</Notice>
      </>
    );
  }

  const find = (d: TileDrag) =>
    d.kind === "pending" ? staging.changes.find((c) => c.id === d.id) : undefined;
  const stage = (d: TileDrag, to: Column, mode: "copy" | "move") =>
    d.kind === "tile"
      ? dispatch({ type: "place", tile: d.tile, from: d.from, to, mode })
      : find(d) && dispatch({ type: "relocate", id: d.id, to, mode });
  const actions: TileActions = {
    canPlaceIn: (c: Column) => c !== "team" || teamId !== "",
    place: (d, to, mode) => {
      const source = d.kind === "tile" ? d.tile : find(d)?.tile;
      const from = d.kind === "tile" ? d.from : find(d)?.from;
      // Installing a deprecated Catalog skill asks first; Cancel stages nothing.
      if (source?.state === "deprecated" && from === "catalog" && to === "team") {
        setAsk({ drag: d, to, mode });
        return;
      }
      stage(d, to, mode);
    },
    remove: (tile, from) => dispatch({ type: "remove", tile, from }),
    drop: (id) => dispatch({ type: "drop", id }),
    handlers: {
      onAccess: (id, access) => dispatch({ type: "setAccess", id, access }),
      onAcknowledge: (id, value) => dispatch({ type: "acknowledge", id, value }),
      onManifest: (id, manifest) => dispatch({ type: "setManifest", id, manifest }),
    },
    setDrag,
  };
  const staged = staging.changes.length;
  const teamPicker = (
    <label className="mb-2 flex flex-col gap-1 text-sm">
      <span>Workspace</span>
      <Select value={teamId} disabled={staged > 0} onChange={(e) => qs.setTeamId(e.target.value)}>
        <option value="">Choose a Workspace…</option>
        {qs.teams.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
            {t.member ? "" : " (not a member)"}
          </option>
        ))}
      </Select>
      {staged > 0 && (
        <span className="text-xs text-console-muted">Save or Discard to change Workspace.</span>
      )}
    </label>
  );
  const common = {
    previews: qs.previews,
    actions,
    drag,
    onUndo: (id: string) => dispatch({ type: "drop", id }),
  };

  return (
    <>
      {header}
      <div role="status" aria-live="polite" className="sr-only">
        {qs.announcement}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button
          ref={saveButton}
          variant="primary"
          disabled={staged === 0 || qs.previewing || qs.problems.length > 0}
          onClick={() => setSaving(true)}
        >
          Save
        </Button>
        <Button disabled={staged === 0} onClick={() => dispatch({ type: "discard" })}>
          Discard
        </Button>
        <span className="text-sm text-console-muted">
          {staged === 0
            ? "No changes staged."
            : `${staged} staged ${staged === 1 ? "change" : "changes"}.`}
        </span>
      </div>
      {qs.problems.length > 0 && !qs.previewing && (
        <Notice tone="warn" className="mb-3">
          Before you can Save: {qs.problems.join("; ")}.
        </Notice>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <QuickSetupColumn
          column="catalog"
          items={columns?.catalog ?? null}
          empty="No catalog skills."
          {...common}
        />
        <QuickSetupColumn
          column="team"
          items={columns?.team ?? null}
          header={teamPicker}
          empty={teamId ? "No skills in this Workspace." : "Choose a Workspace to see its skills."}
          {...common}
        />
        <QuickSetupColumn
          column="mine"
          items={columns?.mine ?? null}
          header={
            <p className="m-0 mb-2 text-xs text-console-muted">
              {COLUMN_LABELS.mine} keeps your skills: moving out of it copies.
            </p>
          }
          empty="You have no skills of your own yet."
          {...common}
        />
      </div>
      <ConfirmDialog
        open={ask !== null}
        onOpenChange={(o) => {
          if (!o) setAsk(null);
        }}
        title="Install a deprecated skill?"
        description="This Catalog skill is deprecated: it takes no new installs by default. Install it in the Workspace anyway?"
        confirmLabel="Install anyway"
        tone="primary"
        onConfirm={() => {
          if (ask) stage(ask.drag, ask.to, ask.mode);
          setAsk(null);
        }}
      />
      <SaveDialog
        open={saving}
        items={qs.previews}
        results={qs.results}
        pending={qs.applying}
        onConfirm={() => void qs.apply()}
        onClose={() => {
          setSaving(false);
          if (qs.results) qs.finish();
        }}
        returnFocus={() => saveButton.current}
      />
    </>
  );
}
