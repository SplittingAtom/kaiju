"use client";

/**
 * The file editor's tools (KOBE-615, KOBE-970). The row itself is `FileToolbar`
 * (`file-toolbar.tsx`); this module keeps the bordered text button the panels below it use
 * (History's list, Save As, a proposal's review) and the view switch's tool.
 */
import { CodeIcon, EyeIcon } from "lucide-react";
import type { ToolbarSegmented } from "../../lib/files/toolbar";
import type { TextMode } from "./text-modes";

export type { ToolbarAction, ToolGroup } from "../../lib/files/toolbar";

/** A panel's text button (not the toolbar's: those are icons, `toolbar-tools.tsx`). */
export const TOOL_BUTTON =
  "hover:bg-muted inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs disabled:opacity-50";

/**
 * Rendered or Raw (TB-5): two icon buttons, eye and code, one pressed; never folds. Each is named
 * by its mode, so "Raw" is a button whatever the mode.
 */
export function viewTool(mode: TextMode, onMode: (mode: TextMode) => void): ToolbarSegmented {
  return {
    kind: "segmented",
    id: "view",
    label: "View",
    value: mode,
    options: [
      { value: "rendered", label: "Rendered", icon: EyeIcon },
      { value: "raw", label: "Raw", icon: CodeIcon },
    ],
    onChoose: (value) => onMode(value === "raw" ? "raw" : "rendered"),
  };
}
