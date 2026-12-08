import type { Page } from "@playwright/test";

/**
 * The in-page checks of the icon sweep (KOBE-898, tests/icon-sweep.spec.ts). One call looks at
 * what is on screen now and reports icons and pictures that render empty, invisible or broken:
 *
 * - `icon-zero-size`: an icon-only control (button, `[role=button]`, link) whose svg has no width
 *   or height (KOBE-897: padding squeezed the ⋯ glyph out of its box);
 * - `icon-empty-glyph`: the svg has a size but nothing drawn in it (an icon that resolved to nothing);
 * - `icon-no-paint`: neither stroke nor fill on the glyph;
 * - `icon-contrast`: the glyph's colour is under 3:1 on the control's effective background;
 * - `icon-invisible`: the glyph is transparent (opacity 0 or `visibility: hidden`) while its
 *   control is on screen; such controls come back in `hidden` for a hover and focus re-check,
 *   since many rows reveal their actions on hover;
 * - `svg-collapsed`: any other drawing squeezed to zero by a visible parent (empty-state art, logos);
 * - `img-broken`: an `<img>` that finished loading with no picture.
 *
 * Disabled controls are not held to the contrast or opacity checks (WCAG exempts them). The page
 * gets `data-icon-sweep` ids on the controls it reports, so the spec can hover and screenshot them.
 */

export type FindingKind =
  | "icon-zero-size"
  | "icon-empty-glyph"
  | "icon-no-paint"
  | "icon-contrast"
  | "icon-invisible"
  | "svg-collapsed"
  | "img-broken"
  | "favicon-broken"
  | "icon-untinted";

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Finding {
  readonly kind: FindingKind;
  /** The control's accessible name (aria-label, title) or a short description of the element. */
  readonly label: string;
  /** A short CSS path to the element, for finding it in the code. */
  readonly where: string;
  readonly detail: string;
  /** The `data-icon-sweep` id set on the element, for hover and screenshots. */
  readonly id: string;
  readonly box: Box;
}

export interface ScanResult {
  readonly findings: Finding[];
  /** Ids of icon-only controls whose glyph is transparent at rest (hover/focus re-check). */
  readonly hidden: string[];
  /** Icon-only controls looked at (coverage). */
  readonly checked: number;
  /**
   * Not failures: quiet icon controls whose lucide glyph does not take the preset's
   * `--kaiju-icon-color` (KOBE-912) where the preset sets one. The long tail of controls styled
   * outside the shared buttons; listed for review, since some keep their colour on purpose.
   */
  readonly untinted: Finding[];
}

/** Icon contrast floor (WCAG 1.4.11, non-text contrast). */
export const MIN_ICON_CONTRAST = 3;

export interface ScanOptions {
  /** Only these ids (the hover/focus re-check of one control). */
  readonly only?: string;
}

/**
 * Runs the checks in the page. The scope is the open dialogs, menus and listboxes when one is
 * open (a console panel, a popup), else the whole page; anything inert or aria-hidden is skipped.
 */
export function scanPage(page: Page, options: ScanOptions = {}): Promise<ScanResult> {
  return page.evaluate(
    ({ minContrast, only }) => {
      let seq = Number(document.documentElement.dataset["iconSweepSeq"] ?? "0");
      const idOf = (el: Element): string => {
        const known = el.getAttribute("data-icon-sweep");
        if (known) return known;
        seq += 1;
        el.setAttribute("data-icon-sweep", String(seq));
        return String(seq);
      };

      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      if (ctx === null) throw new Error("no 2d canvas");
      const rgba = (css: string): [number, number, number, number] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "rgba(0, 0, 0, 0)";
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
      };
      const luminance = ([r, g, b]: readonly number[]): number => {
        const lin = (v = 0) => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      };
      const contrast = (a: readonly number[], b: readonly number[]): number => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
        return (hi + 0.05) / (lo + 0.05);
      };

      const cssPath = (el: Element): string => {
        const parts: string[] = [];
        let node: Element | null = el;
        while (node && node !== document.body && parts.length < 4) {
          const slot = node.getAttribute("data-slot");
          const cls = [...node.classList].filter((c) => !c.includes(":")).slice(0, 2);
          parts.unshift(
            node.tagName.toLowerCase() +
              (node.id ? `#${node.id}` : "") +
              (slot ? `[data-slot=${slot}]` : "") +
              (cls.length ? `.${cls.join(".")}` : ""),
          );
          node = node.parentElement;
        }
        return parts.join(" > ");
      };
      const labelOf = (el: Element): string =>
        el.getAttribute("aria-label") ??
        el.getAttribute("title") ??
        el.getAttribute("alt") ??
        (el.getAttribute("aria-labelledby")
          ? document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent?.trim()
          : undefined) ??
        (el.getAttribute("src") ? `img ${el.getAttribute("src")?.slice(0, 80)}` : "");
      const boxOf = (el: Element) => {
        const r = el.getBoundingClientRect();
        return {
          x: r.x + window.scrollX,
          y: r.y + window.scrollY,
          width: r.width,
          height: r.height,
        };
      };

      /** Hidden from people: inert, aria-hidden, not rendered, or covered by something else. */
      const hiddenFromPeople = (el: Element): boolean => {
        if (el.closest("[inert], [aria-hidden='true']")) return true;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return true;
        const style = getComputedStyle(el);
        if (style.visibility === "hidden" || style.display === "none") return true;
        // Clipped away by an ancestor that hides overflow (a collapsed section). A fixed box
        // escapes its ancestors' clipping, so the walk ends there; scrollers still count as shown.
        for (let node: Element | null = el; node?.parentElement; node = node.parentElement) {
          if (getComputedStyle(node).position === "fixed") break;
          const s = getComputedStyle(node.parentElement);
          const clips = (v: string) => v === "hidden" || v === "clip";
          if (!clips(s.overflowX) || !clips(s.overflowY)) continue;
          const p = node.parentElement.getBoundingClientRect();
          if (r.right <= p.left || r.left >= p.right || r.bottom <= p.top || r.top >= p.bottom)
            return true;
        }
        // On screen: something else must not cover the middle of it.
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx >= 0 && cy >= 0 && cx < window.innerWidth && cy < window.innerHeight) {
          const hit = document.elementFromPoint(cx, cy);
          if (hit && !el.contains(hit) && !hit.contains(el)) return true;
        }
        return false;
      };

      /** The opacity the element really gets: its own times every ancestor's. */
      const effectiveOpacity = (el: Element): number => {
        let out = 1;
        for (let node: Element | null = el; node; node = node.parentElement) {
          out *= Number(getComputedStyle(node).opacity);
        }
        return out;
      };
      /** The first painted background behind `el` (transparent layers fall through). */
      const backgroundOf = (el: Element): [number, number, number, number] => {
        for (let node: Element | null = el; node; node = node.parentElement) {
          const c = rgba(getComputedStyle(node).backgroundColor);
          if (c[3] > 0.5) return c;
        }
        return rgba(getComputedStyle(document.body).backgroundColor || "white");
      };
      const SHAPES = "path, circle, rect, line, polyline, polygon, ellipse, use, text, image";
      /** The colour the glyph is drawn in: the first shape's stroke, else its fill. */
      const glyphPaint = (svg: SVGSVGElement): [number, number, number, number] | null => {
        const shape = svg.querySelector(SHAPES) ?? svg;
        const s = getComputedStyle(shape);
        for (const css of [s.stroke, s.fill]) {
          if (!css || css === "none" || css.startsWith("url(")) continue;
          const c = rgba(css);
          if (c[3] > 0) return c;
        }
        // A gradient or pattern fill paints too: treat it as painted, not as missing.
        if ([s.stroke, s.fill].some((css) => css?.startsWith("url("))) return [-1, -1, -1, 1];
        return null;
      };
      /** Text a sighted person sees in the control (sr-only text excluded). */
      const visibleText = (el: Element): string => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let out = "";
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const text = n.textContent?.trim() ?? "";
          if (!text) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          const r = range.getBoundingClientRect();
          if (r.width > 2 && r.height > 2 && !hiddenFromPeople(n.parentElement ?? el)) out += text;
        }
        return out;
      };
      const disabled = (el: Element): boolean =>
        el.matches(":disabled, [aria-disabled='true'], [data-disabled]");

      // Scope: the open dialogs, menus and listboxes, else the page.
      const popups = [
        ...document.querySelectorAll(
          "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-radix-popper-content-wrapper]",
        ),
      ].filter((el) => !hiddenFromPeople(el) || el.getBoundingClientRect().width > 0);
      const roots: Element[] = popups.length ? popups : [document.body];
      const within = (selector: string): Element[] => [
        ...new Set(roots.flatMap((root) => [...root.querySelectorAll(selector)])),
      ];

      const findings: Array<{
        kind: string;
        label: string;
        where: string;
        detail: string;
        id: string;
        box: { x: number; y: number; width: number; height: number };
      }> = [];
      const hidden: string[] = [];
      let checked = 0;
      const untinted: typeof findings = [];
      // The preset's icon colour, resolved; none when the preset leaves it unset.
      const probe = document.createElement("span");
      probe.style.color = "var(--kaiju-icon-color, rgba(1, 2, 3, 0.5))";
      document.body.append(probe);
      const tintCss = getComputedStyle(probe).color;
      probe.remove();
      const tint = tintCss.replace(/\s/g, "") === "rgba(1,2,3,0.5)" ? null : rgba(tintCss);
      const active = (el: Element) =>
        el.matches(
          ":hover, [aria-expanded='true'], [aria-pressed='true'], [aria-current], [data-state='open'], [data-state='on'], [data-state='active'], [aria-selected='true']",
        );
      const report = (kind: string, el: Element, detail: string, labelFrom: Element = el) =>
        findings.push({
          kind,
          label: labelOf(labelFrom) || cssPath(labelFrom),
          where: cssPath(el),
          detail,
          id: idOf(labelFrom),
          box: boxOf(labelFrom),
        });

      // Icon-only controls.
      const controls = within("button, [role=button], a[href]").filter(
        (el) => !only || el.getAttribute("data-icon-sweep") === only,
      );
      const checkedSvgs = new Set<Element>();
      for (const control of controls) {
        // A control may hold several glyphs and show one (the theme toggle's sun and moon).
        const svgs = [...control.querySelectorAll("svg")].filter(
          (s) => !s.parentElement?.closest("svg"),
        );
        if (svgs.length === 0) continue;
        for (const s of svgs) checkedSvgs.add(s);
        const svg = svgs.find((s) => s.getClientRects().length > 0) ?? (svgs[0] as SVGSVGElement);
        if (control.querySelector("img")) continue; // a logo or avatar carries the control
        if (hiddenFromPeople(control) && !only) continue;
        if (visibleText(control)) continue;
        checked += 1;
        const box = svg.getBoundingClientRect();
        if (box.width < 1 || box.height < 1) {
          report(
            "icon-zero-size",
            svg,
            `svg ${box.width.toFixed(1)}x${box.height.toFixed(1)} in a ${control.getBoundingClientRect().width.toFixed(0)}px control`,
            control,
          );
          continue;
        }
        let drawn: DOMRect | null;
        try {
          drawn = svg.getBBox();
        } catch {
          drawn = null; // not rendered yet: the size check above covers it
        }
        if (drawn && drawn.width === 0 && drawn.height === 0) {
          report("icon-empty-glyph", svg, "the svg draws nothing", control);
          continue;
        }
        const paint = glyphPaint(svg);
        if (paint === null) {
          report("icon-no-paint", svg, "neither stroke nor fill", control);
          continue;
        }
        if (disabled(control)) continue;
        const opacity = effectiveOpacity(svg);
        const svgStyle = getComputedStyle(svg);
        if (opacity < 0.05 || svgStyle.visibility === "hidden") {
          if (only) {
            report(
              "icon-invisible",
              svg,
              `opacity ${opacity.toFixed(2)} on hover and focus`,
              control,
            );
          } else {
            hidden.push(idOf(control));
          }
          continue;
        }
        if (paint[0] < 0) continue; // gradient: no single colour to measure
        if (
          tint &&
          svg.classList.contains("lucide") &&
          ![...svg.classList].some((c) => c.startsWith("text-")) &&
          !active(control) &&
          // Filled buttons (Send, primary) keep their glyph on the fill, as KOBE-912 decided.
          rgba(getComputedStyle(control).backgroundColor)[3] <= 0.5 &&
          paint.slice(0, 3).some((v, i) => Math.abs(v - (tint[i] ?? 0)) > 8)
        ) {
          untinted.push({
            kind: "icon-untinted",
            label: labelOf(control) || cssPath(control),
            where: cssPath(control),
            detail: `glyph rgb(${paint.slice(0, 3).join(",")}), preset icon colour rgb(${tint.slice(0, 3).join(",")})`,
            id: idOf(control),
            box: boxOf(control),
          });
        }
        const bg = backgroundOf(control);
        const alpha = paint[3] * opacity;
        const fg = [0, 1, 2].map((i) => (paint[i] ?? 0) * alpha + (bg[i] ?? 0) * (1 - alpha));
        const ratio = contrast(fg, bg);
        if (ratio < minContrast) {
          const shown = (c: readonly number[]) => `rgb(${c.slice(0, 3).map(Math.round).join(",")})`;
          report(
            "icon-contrast",
            svg,
            `${ratio.toFixed(2)}:1, glyph ${shown(fg)} on ${shown(bg)}`,
            control,
          );
        }
      }
      if (only) {
        document.documentElement.dataset["iconSweepSeq"] = String(seq);
        return { findings, hidden, checked, untinted };
      }

      // Other drawings squeezed to nothing by a parent that has room (empty-state art, logos).
      for (const svg of within("svg")) {
        if (checkedSvgs.has(svg) || svg.closest("button, [role=button], a[href]")) continue;
        if (svg.parentElement?.closest("svg")) continue; // nested svg
        if (!svg.querySelector(SHAPES)) continue; // defs-only (gradients, filters)
        const parent = svg.parentElement;
        if (!parent || hiddenFromPeople(parent)) continue;
        const style = getComputedStyle(svg);
        if (style.position === "absolute" || style.position === "fixed") continue;
        if (style.display === "none" || style.visibility === "hidden") continue;
        const r = svg.getBoundingClientRect();
        const p = parent.getBoundingClientRect();
        if ((r.width < 1 || r.height < 1) && p.width >= 8 && p.height >= 8) {
          report(
            "svg-collapsed",
            svg,
            `svg ${r.width.toFixed(1)}x${r.height.toFixed(1)} in a ${p.width.toFixed(0)}x${p.height.toFixed(0)} parent`,
            parent,
          );
        }
      }

      // Pictures that finished loading without a picture.
      for (const img of within("img") as HTMLImageElement[]) {
        if (!img.currentSrc && !img.getAttribute("src")) continue;
        if (!img.complete || img.naturalWidth > 0) continue;
        if (img.closest("[inert], [aria-hidden='true']") && img.getBoundingClientRect().width < 1)
          continue;
        report("img-broken", img, `failed to load ${img.currentSrc || img.src}`.slice(0, 200));
      }

      document.documentElement.dataset["iconSweepSeq"] = String(seq);
      return { findings, hidden, checked, untinted };
    },
    { minContrast: MIN_ICON_CONTRAST, only: options.only },
  ) as Promise<ScanResult>;
}
