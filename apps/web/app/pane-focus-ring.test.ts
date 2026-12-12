import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * KOBE-971 TL-1: the focused pane's ring in split view is a 1px inset line drawn on a layer that
 * takes no space, so focusing a pane moves nothing. Its colour is the brand focus token, which
 * lib/theme/presets.test.ts holds at 3:1 on every page and panel of all presets, light and dark
 * (`--ring` is exempt there for the default preset, whose grey is under 3:1 on a white page).
 * Forced colours keep a 2px system outline.
 */
const WEB = fileURLToPath(new URL("../", import.meta.url));
const CHAT = readFileSync(join(WEB, "app/chat-global.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** The declarations of the first rule whose selector is exactly `selector`, after `from`. */
function rule(selector: string, from = 0): string {
  const at = CHAT.indexOf(`${selector} {`, from);
  if (at < 0) throw new Error(`no rule ${selector}`);
  const start = CHAT.indexOf("{", at) + 1;
  return CHAT.slice(start, CHAT.indexOf("}", start));
}

const RING = "[data-kaiju-chat] [data-kaiju-pane-focused]::after";

describe("the focused pane's ring (KOBE-971)", () => {
  it("is a 1px inset line in the brand focus colour", () => {
    const ring = rule(RING);
    expect(ring).toMatch(/box-shadow:\s*inset 0 0 0 1px var\(--kaiju-brand-focus\);/);
    expect(ring).not.toMatch(/2px/);
  });

  it("takes no layout space and no pointer", () => {
    const ring = rule(RING);
    expect(ring).toMatch(/position:\s*absolute/);
    expect(ring).toMatch(/inset:\s*0/);
    expect(ring).toMatch(/pointer-events:\s*none/);
    expect(ring).not.toMatch(/\bborder(-width)?:/);
    expect(ring).not.toMatch(/\boutline:/);
  });

  it("keeps a 2px system outline in forced colours", () => {
    // The second rule for the ring is the one inside its forced-colours block.
    const forced = rule(RING, CHAT.indexOf(`${RING} {`) + 1);
    expect(forced).toMatch(/outline:\s*2px solid Highlight/);
    expect(forced).toMatch(/box-shadow:\s*none/);
  });
});
