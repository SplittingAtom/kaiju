"use client";

/**
 * The PDF viewer's controls (KOBE-801): page navigation with a page field and the count, zoom,
 * fit to width / fit page, and find in the document (its own row while open). KOBE-970: they are
 * the PDF's tools in the one-row file toolbar. Every control is
 * a labelled button or field; the keys are in the viewer (`pdf-viewer.tsx`).
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { parsePageInput } from "../../lib/files/viewer";
import {
  commandTool,
  FOLD,
  TOOL_SHORTCUTS,
  type CustomToolStop,
  type ToolGroup,
} from "../../lib/files/toolbar";
import { IconAction } from "../shell/icon-action";
import { FileToolbar } from "./file-toolbar";
import type { PdfFind } from "./use-pdf-find";

export type ZoomMode = "fit-width" | "fit-page" | "custom";

const FIELD =
  "border-input bg-background h-6 rounded-md border px-1.5 text-center text-xs tabular-nums";

function PageField({
  page,
  count,
  onPage,
  stop,
}: {
  readonly page: number;
  readonly count: number;
  onPage(page: number): void;
  readonly stop: CustomToolStop;
}) {
  const [text, setText] = useState(String(page));
  useEffect(() => setText(String(page)), [page]);
  const commit = () => {
    const next = parsePageInput(text, count);
    if (next === null) setText(String(page));
    else onPage(next);
  };
  return (
    <span className="flex items-center gap-1 text-xs">
      <input
        {...stop}
        onFocus={(e) => {
          stop.onFocus();
          e.target.select();
        }}
        aria-label="Page number"
        inputMode="numeric"
        className={`${FIELD} w-12`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setText(String(page));
        }}
      />
      <span className="text-muted-foreground whitespace-nowrap">{`of ${count}`}</span>
    </span>
  );
}

export interface PdfToolbarProps {
  readonly page: number;
  readonly count: number;
  readonly scale: number;
  readonly mode: ZoomMode;
  readonly findOpen: boolean;
  onPage(page: number): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onMode(mode: "fit-width" | "fit-page"): void;
  onToggleFind(): void;
}

/**
 * The PDF viewer's row in the file toolbar (KOBE-970): page navigation and its field never fold;
 * Fit page folds first, then the zoom, then Find.
 */
export function pdfTools(p: PdfToolbarProps): readonly ToolGroup[] {
  return [
    {
      id: "pages",
      label: "Pages",
      tools: [
        commandTool("viewer-previous-page", {
          disabled: p.page <= 1,
          onSelect: () => p.onPage(p.page - 1),
        }),
        commandTool("viewer-next-page", {
          disabled: p.page >= p.count,
          onSelect: () => p.onPage(p.page + 1),
        }),
        {
          kind: "custom",
          id: "page-number",
          label: "Page number",
          render: (stop) => (
            <PageField page={p.page} count={p.count} onPage={p.onPage} stop={stop} />
          ),
        },
      ],
    },
    {
      id: "zoom",
      label: "Zoom",
      tools: [
        commandTool("viewer-zoom-out", {
          shortcut: TOOL_SHORTCUTS.zoomOut,
          fold: FOLD.extra + 1,
          unit: "zoom",
          onSelect: p.onZoomOut,
        }),
        {
          kind: "text",
          id: "zoom-level",
          label: "Zoom",
          text: `${Math.round(p.scale * 100)}%`,
          fold: FOLD.extra + 1,
          unit: "zoom",
        },
        commandTool("viewer-zoom-in", {
          shortcut: TOOL_SHORTCUTS.zoomIn,
          fold: FOLD.extra + 1,
          unit: "zoom",
          onSelect: p.onZoomIn,
        }),
        commandTool("viewer-fit-width", {
          shortcut: TOOL_SHORTCUTS.fit,
          pressed: p.mode === "fit-width",
          fold: FOLD.extra + 2,
          onSelect: () => p.onMode("fit-width"),
        }),
        commandTool("viewer-fit-page", {
          pressed: p.mode === "fit-page",
          fold: FOLD.extra,
          onSelect: () => p.onMode("fit-page"),
        }),
      ],
    },
    {
      id: "find",
      label: "Find",
      tools: [
        commandTool("viewer-find", {
          shortcut: TOOL_SHORTCUTS.find,
          pressed: p.findOpen,
          fold: FOLD.run,
          onSelect: p.onToggleFind,
        }),
      ],
    },
  ];
}

export function PdfToolbar(p: PdfToolbarProps) {
  return <FileToolbar label="PDF controls" groups={pdfTools(p)} />;
}

function findStatus(find: PdfFind): string {
  if (find.query.trim() === "") return "";
  if (find.searching) return "Searching…";
  if (find.total === 0) return "No matches";
  return `${(find.current ?? 0) + 1} of ${find.total}`;
}

export function PdfFindBar({ find, onClose }: { readonly find: PdfFind; onClose(): void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) find.previous();
      else find.next();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };
  const none = find.total === 0;
  return (
    <div
      role="search"
      aria-label="Find in document"
      className="bg-background flex shrink-0 items-center gap-1 border-b px-2 py-1"
    >
      <input
        ref={input}
        type="search"
        aria-label="Find in document"
        placeholder="Find in document"
        className="border-input bg-background h-7 min-w-0 flex-1 rounded-md border px-2 text-sm"
        value={find.query}
        onChange={(e) => find.setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <span role="status" className="text-muted-foreground min-w-20 text-xs whitespace-nowrap">
        {findStatus(find)}
      </span>
      <IconAction
        command="viewer-find-previous"
        size="sm"
        shortcut="Shift+Enter"
        disabled={none}
        onClick={find.previous}
      />
      <IconAction
        command="viewer-find-next"
        size="sm"
        shortcut="Enter"
        disabled={none}
        onClick={find.next}
      />
      <IconAction command="viewer-find-close" size="sm" shortcut="Escape" onClick={onClose} />
    </div>
  );
}
