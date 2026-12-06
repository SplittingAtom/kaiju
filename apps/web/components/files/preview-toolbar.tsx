"use client";

/**
 * The Rendered HTML tab's toolbar (KOBE-880, html-iteration HI12): width presets, zoom, Reload,
 * Pick an element and the page errors badge. Every control is a labelled button.
 */
import {
  CircleAlertIcon,
  MinusIcon,
  MousePointerClickIcon,
  PlusIcon,
  RotateCwIcon,
} from "lucide-react";
import { PREVIEW_WIDTHS, ZOOM_LEVELS, type PreviewWidth } from "../../lib/files/preview-tools";
import { Button } from "../ui/button";

export interface PreviewToolbarProps {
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

export function PreviewToolbar(p: PreviewToolbarProps) {
  const at = ZOOM_LEVELS.indexOf(p.zoom);
  return (
    <div
      role="toolbar"
      aria-label="Preview tools"
      className="flex shrink-0 flex-wrap items-center gap-1 pb-1"
    >
      <span role="group" aria-label="Width" className="flex items-center gap-0.5">
        {PREVIEW_WIDTHS.map((w) => (
          <Button
            key={w.id}
            type="button"
            size="xs"
            variant={p.width === w.id ? "secondary" : "ghost"}
            aria-pressed={p.width === w.id}
            title={w.px === undefined ? "Full width" : `${w.px} px wide`}
            onClick={() => p.onWidth(w.id)}
          >
            {w.label}
          </Button>
        ))}
      </span>
      <span className="flex items-center gap-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Zoom out"
          disabled={at <= 0}
          onClick={() => p.onZoom(ZOOM_LEVELS[at - 1] ?? p.zoom)}
        >
          <MinusIcon aria-hidden />
        </Button>
        <span
          role="status"
          aria-label="Zoom"
          className="w-10 text-center text-xs tabular-nums"
        >{`${Math.round(p.zoom * 100)}%`}</span>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Zoom in"
          disabled={at >= ZOOM_LEVELS.length - 1}
          onClick={() => p.onZoom(ZOOM_LEVELS[at + 1] ?? p.zoom)}
        >
          <PlusIcon aria-hidden />
        </Button>
      </span>
      <Button type="button" size="xs" variant="ghost" onClick={p.onReload}>
        <RotateCwIcon aria-hidden />
        Reload
      </Button>
      <Button
        type="button"
        size="xs"
        variant={p.picking ? "secondary" : "ghost"}
        aria-pressed={p.picking}
        disabled={!p.canPick}
        title={
          p.canPick
            ? "Click an element in the page to name it in your message (Escape cancels)"
            : "Open a conversation to pick elements"
        }
        onClick={p.onPick}
      >
        <MousePointerClickIcon aria-hidden />
        Pick an element
      </Button>
      {p.errorCount > 0 && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-expanded={p.errorsOpen}
          aria-label={`Page errors: ${p.errorCount}`}
          className="text-destructive"
          onClick={p.onErrors}
        >
          <CircleAlertIcon aria-hidden className="text-destructive" />
          <span aria-hidden>Errors</span>
          <span
            aria-hidden
            className="bg-destructive rounded-full px-1.5 text-[10px] leading-4 text-white tabular-nums"
          >
            {p.errorCount}
          </span>
        </Button>
      )}
    </div>
  );
}
