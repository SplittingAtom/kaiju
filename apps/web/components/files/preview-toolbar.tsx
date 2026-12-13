"use client";

/**
 * The Rendered HTML tab's tools (KOBE-880, html-iteration HI12), compact in the file toolbar's
 * one row (KOBE-970, TB-3): the width as one dropdown (the device's icon), zoom as a "100%"
 * dropdown, Reload and Pick an element as icons, and the page's errors as a red count. They fold
 * first when the row is narrow.
 */
import {
  CircleAlertIcon,
  MonitorIcon,
  MousePointerClickIcon,
  RotateCwIcon,
  SmartphoneIcon,
  TabletIcon,
  type LucideIcon,
} from "lucide-react";
import { FOLD, type Tool, type ToolGroup } from "../../lib/files/toolbar";
import { PREVIEW_WIDTHS, ZOOM_LEVELS, type PreviewWidth } from "../../lib/files/preview-tools";

export interface PreviewToolsProps {
  readonly width: PreviewWidth;
  readonly zoom: number;
  readonly picking: boolean;
  /** Picking needs a composer to put the chip in. */
  readonly canPick: boolean;
  readonly errorCount: number;
  readonly errorsOpen: boolean;
  onWidth(width: PreviewWidth): void;
  onZoom(zoom: number): void;
  onReload(): void;
  onPick(): void;
  onErrors(): void;
}

const DEVICE_ICONS: Record<PreviewWidth, LucideIcon> = {
  phone: SmartphoneIcon,
  tablet: TabletIcon,
  desktop: MonitorIcon,
};

const percent = (zoom: number) => `${Math.round(zoom * 100)}%`;

export function previewTools(p: PreviewToolsProps): ToolGroup {
  const tools: Tool[] = [
    {
      kind: "choice",
      id: "preview-width",
      label: "Width",
      face: "icon",
      fold: FOLD.preview,
      value: p.width,
      options: PREVIEW_WIDTHS.map((w) => ({
        value: w.id,
        label: w.label,
        icon: DEVICE_ICONS[w.id],
        hint: w.px === undefined ? "Full width" : `${w.px} px wide`,
      })),
      onChoose: (value) => {
        const width = PREVIEW_WIDTHS.find((w) => w.id === value);
        if (width) p.onWidth(width.id);
      },
    },
    {
      kind: "choice",
      id: "preview-zoom",
      label: "Zoom",
      face: "text",
      fold: FOLD.preview,
      value: String(p.zoom),
      options: ZOOM_LEVELS.map((z) => ({ value: String(z), label: percent(z) })),
      onChoose: (value) => p.onZoom(Number(value)),
    },
    {
      id: "preview-reload",
      label: "Reload",
      icon: RotateCwIcon,
      fold: FOLD.preview,
      onSelect: p.onReload,
    },
    {
      id: "preview-pick",
      label: "Pick an element",
      icon: MousePointerClickIcon,
      fold: FOLD.preview,
      pressed: p.picking,
      disabled: !p.canPick,
      reason: "Open a conversation to pick elements",
      onSelect: p.onPick,
    },
  ];
  if (p.errorCount > 0) {
    tools.push({
      id: "preview-errors",
      label: "Page errors",
      icon: CircleAlertIcon,
      tone: "danger",
      count: p.errorCount,
      fold: FOLD.preview,
      expanded: p.errorsOpen,
      onSelect: p.onErrors,
    });
  }
  return { id: "preview", label: "Preview", tools };
}
