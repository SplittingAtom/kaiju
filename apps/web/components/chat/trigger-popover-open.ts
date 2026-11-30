/**
 * Whether one of the composer's trigger popovers (the `@` picker, the `/` menu) is open on this
 * input, so it owns Enter, Tab, Escape and the arrows. assistant-ui links the input to the open
 * listbox with `aria-haspopup="listbox"` and `aria-controls` only while a popover is open. Since
 * 0.15.37 it no longer sets `aria-expanded` there (a textarea does not support it), which is what
 * the composer read before (KOBE-822).
 */
export function triggerPopoverOpen(el: Element): boolean {
  return el.getAttribute("aria-haspopup") === "listbox" && el.hasAttribute("aria-controls");
}
