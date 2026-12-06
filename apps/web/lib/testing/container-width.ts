/**
 * happy-dom applies no CSS, so container queries never run in component tests (KOBE-914). This
 * reads the Tailwind container-query classes on an element and its ancestors up to `root` and
 * says whether the element would show in a container (named `name`) `widthPx` wide: an element
 * with `hidden` shows only when one of its `@min-[Nrem]/name:` classes applies.
 */
const REM_PX = 16;

function showsAlone(el: Element, name: string, widthPx: number): boolean {
  const classes = [...el.classList];
  if (!classes.includes("hidden")) return true;
  const prefix = `@min-[`;
  const suffix = `]/${name}:`;
  return classes.some((cls) => {
    if (!cls.startsWith(prefix)) return false;
    const end = cls.indexOf(suffix);
    if (end < 0) return false;
    const size = cls.slice(prefix.length, end);
    const px = size.endsWith("rem") ? Number(size.slice(0, -3)) * REM_PX : Number.NaN;
    return Number.isFinite(px) && widthPx >= px && !cls.endsWith(":hidden");
  });
}

/** Whether `el` shows when the container `name` (an ancestor up to `root`) is `widthPx` wide. */
export function visibleAt(el: Element, root: Element, name: string, widthPx: number): boolean {
  for (let node: Element | null = el; node !== null; node = node.parentElement) {
    if (!showsAlone(node, name, widthPx)) return false;
    if (node === root) return true;
  }
  throw new Error("visibleAt: the element is not inside root");
}
