import { describe, expect, it } from "vitest";
import { buttonVariants as chatButton } from "./button";
import { buttonVariants as consoleButton } from "./console/button";
import { ICON_TINT } from "./icon-tint";

/** KOBE-912: quiet buttons draw their icons in `--kaiju-icon-color` (app/theme.css). */
describe("icon tint (KOBE-912)", () => {
  it("tints lucide icons without a colour of their own, and gives way on hover, open and current", () => {
    const classes = ICON_TINT.split(" ");
    expect(classes).toContain("[--kaiju-icon-now:var(--kaiju-icon-color,currentColor)]");
    expect(classes).toContain("[&_svg.lucide:not([class*='text-'])]:text-(--kaiju-icon-now)");
    for (const state of [
      "hover",
      "aria-expanded",
      "aria-[current=page]",
      "data-[state=open]",
      "data-[state=on]",
      "data-[state=active]",
    ]) {
      expect(classes, state).toContain(`${state}:[--kaiju-icon-now:currentColor]`);
    }
    expect(ICON_TINT).not.toContain("aria-pressed");
  });

  it("quiet buttons carry the tint; filled and danger buttons keep their own icon colour", () => {
    for (const variant of ["ghost", "outline"] as const) {
      expect(chatButton({ variant }), variant).toContain(ICON_TINT);
    }
    for (const variant of ["default", "destructive", "secondary", "link"] as const) {
      expect(chatButton({ variant }), variant).not.toContain("--kaiju-icon-now");
    }
    for (const variant of ["ghost", "secondary"] as const) {
      expect(consoleButton({ variant }), variant).toContain(ICON_TINT);
    }
    for (const variant of ["primary", "danger"] as const) {
      expect(consoleButton({ variant }), variant).not.toContain("--kaiju-icon-now");
    }
  });
});
