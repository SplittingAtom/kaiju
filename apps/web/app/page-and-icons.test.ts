import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { contrastRatio } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { asHex, block, THEME_DARK, THEME_LIGHT } from "../lib/theme/theme-css-source.test-helpers";

/**
 * KOBE-912: the grey page and the icon colour. theme.css's `--kaiju-page` and
 * `--kaiju-console-page` are what the two page roots paint behind their floating cards (Catalyst's
 * grey in light, the surface itself in dark); `--kaiju-icon-color` colours the icons of quiet
 * controls, menus, the bar, the rail and the file tree, read with a fallback so a preset that
 * leaves it unset keeps every icon as it was.
 */
const WEB = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(join(WEB, path), "utf8");

function hexOf(theme: ReadonlyMap<string, string>, token: string): string {
  const value = theme.get(token);
  if (value === undefined) throw new Error(`no ${token}`);
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref) return hexOf(theme, ref[1] as string);
  const hex = asHex(value);
  if (hex === null) throw new Error(`${token}: ${value} is not measurable`);
  return hex;
}

describe("the page (KOBE-912)", () => {
  it("is Catalyst's grey in light and the surface itself in both dark blocks", () => {
    expect(THEME_LIGHT.get("--kaiju-page")).toBe("#f0f2f5");
    expect(THEME_LIGHT.get("--kaiju-console-page")).toBe("#f0f2f5");
    expect(THEME_DARK.get("--kaiju-page")).toBe("var(--background)");
    expect(THEME_DARK.get("--kaiju-console-page")).toBe("var(--kaiju-console-bg)");
    const css = read("app/theme.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const osDark = block(
      block(css, "@media (prefers-color-scheme: dark)"),
      ':root:not([data-theme="light"])',
    );
    expect(osDark).toContain("--kaiju-page: var(--background)");
    expect(osDark).toContain("--kaiju-console-page: var(--kaiju-console-bg)");
  });

  it("cards, menus and the composer stay white: only the page roots paint the grey", () => {
    for (const surface of ["--background", "--card", "--popover"]) {
      expect(THEME_LIGHT.get(surface), surface).toBe("oklch(1 0 0)");
    }
    expect(THEME_LIGHT.get("--kaiju-console-bg")).toBe("#ffffff");
    expect(block(read("components/chat/chat.module.css"), ".app")).toContain(
      "background: var(--kaiju-page)",
    );
    expect(read("components/ui/console/layout.tsx")).toContain("bg-(--kaiju-console-page)");
    expect(read("components/admin/site/appearance-preview.tsx")).toContain(
      "bg-(--kaiju-console-page)",
    );
  });

  for (const [name, theme] of [
    ["light", THEME_LIGHT],
    ["dark", THEME_DARK],
  ] as const) {
    it(`text, links and status colours keep AA on the page (${name})`, () => {
      const pairs: [string, string][] = [
        ["--foreground", "--kaiju-page"],
        ["--muted-foreground", "--kaiju-page"],
        ["--kaiju-brand-link", "--kaiju-page"],
        ["--kaiju-console-fg", "--kaiju-console-page"],
        ["--kaiju-console-muted", "--kaiju-console-page"],
        ["--kaiju-brand-link", "--kaiju-console-page"],
      ];
      for (const status of [
        "--kaiju-status-running",
        "--kaiju-status-attention",
        "--kaiju-status-failed",
        "--kaiju-status-done",
        "--kaiju-status-idle",
        "--admin-danger",
      ]) {
        pairs.push([status, "--kaiju-page"], [status, "--kaiju-console-page"]);
      }
      for (const [fg, bg] of pairs) {
        const ratio = contrastRatio(hexOf(theme, fg), hexOf(theme, bg));
        expect(ratio, `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`icons keep 3:1 on the page, panels and cards (${name}, WCAG 1.4.11)`, () => {
      expect(theme.get("--kaiju-icon-color")).toBe("var(--kaiju-brand-link)");
      for (const bg of [
        "--kaiju-page",
        "--kaiju-console-page",
        "--background",
        "--card",
        "--popover",
        "--muted",
        "--kaiju-console-bg",
        "--kaiju-console-panel",
      ]) {
        const ratio = contrastRatio(hexOf(theme, "--kaiju-icon-color"), hexOf(theme, bg));
        expect(ratio, bg).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it("the icon colour has no dark value of its own: it follows the link of the scheme", () => {
    const css = read("app/theme.css").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(block(css, ':root[data-theme="dark"]')).not.toContain("--kaiju-icon-color");
    expect(hexOf(THEME_LIGHT, "--kaiju-icon-color")).toBe("#2449c7");
    expect(hexOf(THEME_DARK, "--kaiju-icon-color")).toBe("#8fa8ff");
  });
});

describe("icon colour (KOBE-912)", () => {
  it("Tailwind reads it with a fallback, so an unset colour leaves icons as they were", () => {
    const tw = read("app/tailwind.css");
    expect(tw).toContain("--color-icon: var(--kaiju-icon-color, currentColor);");
    expect(tw).toContain("--color-icon-muted: var(--kaiju-icon-color, var(--muted-foreground));");
  });

  it("menus, the file tree and the folder tree draw their icons in it", () => {
    expect(read("components/ui/action-menu.tsx")).toMatch(/text-icon\b/);
    expect(read("components/shell/text-links.tsx")).toMatch(/text-icon\b/);
    expect(read("components/chat/plus-menu.tsx")).toMatch(/text-icon\b/);
    expect(read("components/shell/folder-tree.tsx")).toContain("text-icon-muted");
    expect(read("components/files/file-browser-parts.tsx")).toContain("text-icon-muted");
    expect(read("components/files/workspace-tree.tsx")).toContain("text-icon-muted");
  });
});
