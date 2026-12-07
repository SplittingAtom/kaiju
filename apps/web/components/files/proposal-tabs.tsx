"use client";

/**
 * The tabs of a proposed edit to an HTML or Markdown file (KOBE-874, html-iteration HI8): New
 * version (the proposed page rendered), Diffs (the change-by-change review) and Old version (the
 * page it replaces, rendered), in that order. A proposal's review opens on Diffs, so the member can
 * accept or reject the changes straight away (KOBE-920, amending HI8); a comparison (History Compare,
 * artifact versions, project commits) opens on New version, the default. The decision buttons
 * (Commit all and Discard all, or the card's Accept and Reject) sit on the tab row, so they show
 * on every tab. Every panel stays mounted: the Diffs editor keeps its accepted and rejected changes
 * while another tab shows, so Commit all from any tab commits what Diffs holds.
 */
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { ARTIFACT_FRAME_SANDBOX } from "../../lib/chat/artifacts";
import { previewOf } from "../../lib/files/preview";
import { cn } from "../../lib/utils";
import { TextView } from "./text-view";

export type ProposalTab = "new" | "diffs" | "old";

const TABS: readonly { readonly id: ProposalTab; readonly label: string }[] = [
  { id: "new", label: "New version" },
  { id: "diffs", label: "Diffs" },
  { id: "old", label: "Old version" },
];

/** A rendered version: an HTML page in the locked-down frame, or Markdown via the safe renderer. */
export type VersionSource =
  | { readonly kind: "frame"; readonly src: string }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "note"; readonly note: string };

/** A page in the sandboxed frame served by the server's frame routes (never `srcdoc`). */
export function HtmlFrame({ src, title }: { readonly src: string; readonly title: string }) {
  return (
    <iframe
      title={title}
      src={src}
      sandbox={ARTIFACT_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      className="h-full min-h-80 w-full flex-1 rounded-md border bg-white"
    />
  );
}

export function VersionView({
  source,
  path,
  title,
}: {
  readonly source: VersionSource;
  readonly path: string;
  /** The frame's accessible name. */
  readonly title: string;
}) {
  switch (source.kind) {
    case "frame":
      return <HtmlFrame src={source.src} title={title} />;
    case "text":
      return (
        <div className="min-h-0 flex-1 overflow-auto">
          <TextView text={source.text} preview={previewOf(path)} />
        </div>
      );
    case "note":
      return (
        <p role="note" className="text-muted-foreground text-sm">
          {source.note}
        </p>
      );
  }
}

export function ProposalTabs({
  name,
  actions,
  newVersion,
  diffs,
  oldVersion,
  compact = false,
  initialTab = "new",
}: {
  /** The file's name, for the tab list's accessible name. */
  readonly name: string;
  /** The decision buttons, at the end of the tab row. */
  readonly actions: ReactNode;
  readonly newVersion: ReactNode;
  readonly diffs: ReactNode;
  readonly oldVersion: ReactNode;
  /** In a proposal card: a fixed height instead of filling the column. */
  readonly compact?: boolean;
  /** The tab shown first: proposal reviews pass "diffs" (KOBE-920); comparisons keep "new". */
  readonly initialTab?: ProposalTab;
}) {
  const [tab, setTab] = useState<ProposalTab>(initialTab);
  const base = useId();
  const tabId = (id: ProposalTab) => `${base}-tab-${id}`;
  const panelId = (id: ProposalTab) => `${base}-panel-${id}`;
  const panels: Readonly<Record<ProposalTab, ReactNode>> = {
    new: newVersion,
    diffs,
    old: oldVersion,
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const at = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(at + step + TABS.length) % TABS.length];
    if (!next) return;
    setTab(next.id);
    document.getElementById(tabId(next.id))?.focus();
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-kaiju-proposal-tabs="">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b pb-1">
        <div
          role="tablist"
          aria-label={`Versions of ${name}`}
          className="flex items-center gap-1"
          onKeyDown={onKey}
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              id={tabId(t.id)}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={panelId(t.id)}
              tabIndex={tab === t.id ? 0 : -1}
              className={cn(
                "hover:bg-muted rounded-md px-2 py-0.5 text-xs",
                tab === t.id ? "bg-muted font-medium" : "text-muted-foreground",
              )}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <span className="ms-auto flex gap-1">{actions}</span>
      </div>
      {TABS.map((t) => (
        <div
          key={t.id}
          id={panelId(t.id)}
          role="tabpanel"
          aria-labelledby={tabId(t.id)}
          hidden={tab !== t.id}
          data-kaiju-proposal-tab={t.id}
          className={cn(
            "min-h-0 min-w-0 flex-col gap-2",
            tab === t.id ? "flex" : "hidden",
            compact ? "h-80" : "flex-1",
          )}
        >
          {panels[t.id]}
        </div>
      ))}
    </div>
  );
}
