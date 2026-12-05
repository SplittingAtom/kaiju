/**
 * The icon colour on a quiet control (KOBE-912, docs/theming.md §4.3): the lucide icons inside a
 * ghost, outline or console secondary button take `--kaiju-icon-color` (the link blue in Default
 * and Catalyst; unset elsewhere, so the fallback, the button's text colour, keeps them as they
 * were). Hovered, open, current or active, the icon takes the button's text colour instead, so
 * the state reads even where the hover fill barely differs from the page. A pressed toggle keeps
 * the tint: its own fill marks it (`aria-pressed:bg-muted`), and the theme toggle, pressed in the
 * dark theme, would otherwise lose its colour there.
 *
 * An icon with a colour class of its own (`text-status-failed`, `text-destructive`) keeps it, and
 * logos and other drawings are not lucide icons, so neither changes. The colour switches through a
 * custom property on the button rather than a second rule on the icon, so a state always wins over
 * the resting colour whatever order the utilities compile in.
 */
export const ICON_TINT = [
  "[--kaiju-icon-now:var(--kaiju-icon-color,currentColor)]",
  "hover:[--kaiju-icon-now:currentColor]",
  "aria-expanded:[--kaiju-icon-now:currentColor]",
  "aria-[current=page]:[--kaiju-icon-now:currentColor]",
  "data-[state=open]:[--kaiju-icon-now:currentColor]",
  "data-[state=on]:[--kaiju-icon-now:currentColor]",
  "data-[state=active]:[--kaiju-icon-now:currentColor]",
  "[&_svg.lucide:not([class*='text-'])]:text-(--kaiju-icon-now)",
].join(" ");
