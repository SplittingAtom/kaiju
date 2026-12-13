"use client";

/**
 * The image viewer of a file tab (KOBE-807), for PNG, JPEG, GIF, WebP and SVG: the image stays an
 * `<img>` from a `data:` URL (SVG is never inlined, so its scripts never run), over a
 * checkerboard that shows transparency, on the viewers' dark surround. Controls: zoom in and out,
 * fit to width (the default; a small image stays at its actual size) and actual size, with the
 * pixel dimensions and the file size. When the image is larger than the column, drag to pan
 * (the arrow keys scroll too, once focused). Keys inside: Mod+= / Mod+- zoom, Mod+0 fit.
 */
import { useRef, useState, type PointerEvent } from "react";
import { formatBytes } from "../../lib/files/format";
import { viewerKey, zoomIn, zoomOut, type Size } from "../../lib/files/viewer";
import { commandTool, FOLD, TOOL_SHORTCUTS, type ToolGroup } from "../../lib/files/toolbar";
import { FileToolbar } from "./file-toolbar";
import { useBoxSize } from "./use-box-size";
import styles from "./viewer.module.css";

type Mode = "fit" | "actual" | "custom";

/** Space around the image, in CSS pixels. */
const PAD = 12;
/** An image without an intrinsic size (some SVGs) lays out like the browser's default box. */
const NO_SIZE: Size = { width: 300, height: 150 };

function useDragPan() {
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const handlers = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const el = e.currentTarget;
      drag.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        left: el.scrollLeft,
        top: el.scrollTop,
      };
      el.setPointerCapture?.(e.pointerId);
      setPanning(true);
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      e.currentTarget.scrollLeft = d.left - (e.clientX - d.x);
      e.currentTarget.scrollTop = d.top - (e.clientY - d.y);
    },
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
      if (drag.current?.id !== e.pointerId) return;
      drag.current = null;
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      setPanning(false);
    },
  };
  return { panning, handlers: { ...handlers, onPointerCancel: handlers.onPointerUp } };
}

/** The image's row in the file toolbar (KOBE-970): Actual size folds first, then the zoom. */
function imageTools(p: {
  readonly scale: number;
  readonly mode: Mode;
  zoom(next: number): void;
  setMode(mode: Mode): void;
}): readonly ToolGroup[] {
  return [
    {
      id: "zoom",
      label: "Zoom",
      tools: [
        commandTool("viewer-zoom-out", {
          shortcut: TOOL_SHORTCUTS.zoomOut,
          fold: FOLD.extra + 1,
          unit: "zoom",
          onSelect: () => p.zoom(zoomOut(p.scale)),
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
          onSelect: () => p.zoom(zoomIn(p.scale)),
        }),
        commandTool("viewer-fit-width", {
          shortcut: TOOL_SHORTCUTS.fit,
          pressed: p.mode === "fit",
          onSelect: () => p.setMode("fit"),
        }),
        commandTool("viewer-actual-size", {
          pressed: p.mode === "actual",
          fold: FOLD.extra,
          onSelect: () => p.setMode("actual"),
        }),
      ],
    },
  ];
}

export function ImageViewer({
  src,
  name,
  size,
}: {
  readonly src: string;
  readonly name: string;
  /** The file's size in bytes. */
  readonly size: number;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const box = useBoxSize(scroller);
  const [natural, setNatural] = useState<Size | null>(null);
  const [mode, setMode] = useState<Mode>("fit");
  const [custom, setCustom] = useState(1);
  const { panning, handlers } = useDragPan();

  const image = natural ?? NO_SIZE;
  // Fit is not held to the zoom floor: an image 10× wider than the column still fits.
  const fit = box.width > PAD * 2 ? Math.min(1, (box.width - PAD * 2) / image.width) : 1;
  const scale = mode === "fit" ? fit : mode === "actual" ? 1 : custom;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const pannable = width + PAD * 2 > box.width || height + PAD * 2 > box.height;

  const zoom = (next: number) => {
    setCustom(next);
    setMode("custom");
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const key = viewerKey(e);
    if (key === null || key === "find") return;
    e.preventDefault();
    if (key === "zoom-in") zoom(zoomIn(scale));
    else if (key === "zoom-out") zoom(zoomOut(scale));
    else setMode("fit");
  };
  const facts = [
    natural ? `${natural.width} × ${natural.height} px` : null,
    formatBytes(size),
  ].filter(Boolean);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <FileToolbar
        label="Image controls"
        groups={imageTools({ scale, mode, zoom, setMode })}
        status={
          <span className="text-muted-foreground text-xs tabular-nums">{facts.join(" · ")}</span>
        }
      />
      <div
        ref={scroller}
        role="region"
        aria-label={name}
        // Scrolls (and pans) with the keyboard once focused.
        tabIndex={0}
        className={`${styles.surround} ${pannable ? (panning ? styles.panning : styles.pannable) : ""} min-h-0 flex-1 touch-none overflow-auto outline-none select-none focus-visible:ring-2 focus-visible:ring-inset`}
        {...(pannable ? handlers : {})}
      >
        <div className="grid h-max min-h-full w-max min-w-full place-items-center p-3">
          <div className={styles.checkerboard}>
            <img
              src={src}
              alt={name}
              draggable={false}
              className="block max-w-none"
              style={{ width, height }}
              onLoad={(e) => {
                const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                setNatural(w > 0 && h > 0 ? { width: w, height: h } : null);
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
