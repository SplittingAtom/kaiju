/**
 * The CE23 keyboard shortcuts (KOBE-225), their pure half: which registry command a key press
 * names, and whether the press may run it where it happened. Fixed, not customizable: the keys
 * live on the commands (`lib/shell/commands.ts`, `Mod` is Cmd on macOS and Ctrl elsewhere); the
 * handler (`components/shell/shortcut-keys.tsx`) runs the command's live binding, the same one its
 * button, the `/` menu and the palette run.
 */
import {
  command,
  COMMANDS,
  PALETTE_NAME,
  type CommandId,
  type RegisteredCommand,
} from "./commands";

/** The twelve, in the spec's order: the `?` sheet lists exactly these. */
export const CE23_SHORTCUTS = [
  "command-palette",
  "new-thread",
  "toggle-rail",
  "files",
  "toggle-artifacts",
  "detail",
  "stop",
  "steer",
  "edit-last-message",
  "previous-thread",
  "next-thread",
  "focus-composer",
] as const satisfies readonly CommandId[];

/**
 * Keyed commands added after CE23, listed in the sheet's own section (KOBE-395: Learn; KOBE-1171:
 * Go to the agent's question).
 */
export const MORE_SHORTCUTS = ["learn", "go-to-question"] as const satisfies readonly CommandId[];

/**
 * The sheet's Columns section (KOBE-913): Mod+Shift+, and Mod+Shift+. (the < and > keys on a US
 * layout: left for the canvas, right for the conversation).
 */
export const COLUMN_SHORTCUTS = [
  "collapse-artifacts",
  "collapse-conversation",
] as const satisfies readonly CommandId[];

/**
 * The sheet's Two conversations section (split conversations SC-D, KOBE-919): Mod+Alt chords, so
 * none takes a key of the browser's or of the twelve.
 */
export const SPLIT_SHORTCUTS = [
  "focus-first-pane",
  "focus-second-pane",
  "open-in-split",
  "close-pane",
  "collapse-pane",
] as const satisfies readonly CommandId[];

/** The sheet's Apps section (KOBE-844): Browse apps, the Workspace Rail's first app (KOBE-1129). */
export const APP_SHORTCUTS = ["browse-apps"] as const satisfies readonly CommandId[];

/** What the sheet adds to a row. */
export const SHEET_NOTES: Partial<Readonly<Record<CommandId, string>>> = {
  "new-thread": "Mod+N works in an installed app only: browsers keep it for a new window.",
};

/** The sheet's words where a command's name is one state of a toggle ("Collapse the Workspace Rail"). */
export const SHEET_NAMES: Partial<Readonly<Record<CommandId, string>>> = {
  "toggle-rail": "Collapse or expand the Workspace Rail",
  files: "Open My Files in the Workspace Rail",
  "browse-apps": "Open the first app in the Workspace Rail",
  detail: "Show or hide all details",
  // The palette's own name, the words of its search box (KOBE-1149).
  "command-palette": PALETTE_NAME,
  "collapse-artifacts": "Collapse or expand the canvas",
  "collapse-conversation": "Collapse or expand the conversation",
  "open-in-split": "Open a conversation in split",
  "close-pane": "Close the focused pane",
  "collapse-pane": "Collapse or expand the focused pane",
};

/** Keys of the message box the `?` sheet also names (not commands of their own). */
export const COMPOSER_KEYS: readonly { readonly keys: string; readonly name: string }[] = [
  { keys: "Enter", name: "Send (queue while the agent works)" },
  { keys: "Shift+Enter", name: "New line" },
  { keys: "↑", name: "Edit your last message, from an empty message box" },
  { keys: "/", name: "Actions, at the start of the message box" },
  { keys: "@", name: "Mention one of your files" },
];

/**
 * Keys of the code editor (KOBE-806, CodeMirror's search keymap; KOBE-805 run and save; KOBE-808,
 * its completion keymap) the `?` sheet also names.
 */
export const EDITOR_KEYS: readonly { readonly keys: string; readonly name: string }[] = [
  { keys: "Mod+S", name: "Save the file" },
  { keys: "Shift+Enter", name: "Run the Python file, or only the selected lines" },
  { keys: "Mod+Enter", name: "Run the whole Python file (a notebook cell: run it)" },
  { keys: "Mod+F", name: "Find (with Replace in the same panel)" },
  { keys: "Mod+G", name: "Find next" },
  { keys: "Shift+Mod+G", name: "Find previous" },
  { keys: "Mod+Alt+F", name: "Replace" },
  { keys: "Mod+Alt+G", name: "Go to line" },
  { keys: "Ctrl+Space", name: "Show completions (on a Mac also Alt+I)" },
  { keys: "Tab", name: "Accept the selected completion (Enter too)" },
  { keys: "Ctrl+Shift+Space", name: "Python: signature and docs from the kernel" },
  { keys: "Escape", name: "Close the find panel, completions or docs" },
];

/** macOS (and iPadOS, which reports itself as a Mac): `Mod` is Cmd there. */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
    ?.platform;
  return /Mac|iPhone|iPad|iOS/i.test(hinted || navigator.platform || navigator.userAgent);
}

/** What a press carries that matters here (a DOM `KeyboardEvent` fits). */
export interface KeyPress {
  readonly key: string;
  readonly code?: string | undefined;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  /**
   * AltGr is held (`getModifierState("AltGraph")`): on Windows and Linux it reports Ctrl+Alt,
   * but it types a character (Polish AltGr+X is `ź`), so it is never a Mod+Alt shortcut.
   */
  readonly altGraph?: boolean | undefined;
}

/** The physical key in the US place of a punctuation shortcut. */
const CODES: Readonly<Record<string, string>> = {
  ",": "Comma",
  ".": "Period",
  "[": "BracketLeft",
  "]": "BracketRight",
  "/": "Slash",
  "\\": "Backslash",
};

/** Characters some layouts type with Shift (German `/` is Shift+7): Shift is theirs to need. */
const SHIFT_FREE: ReadonlySet<string> = new Set(["/", "?"]);

/** A printable ASCII character: what the layout typed is the key (Dvorak, AZERTY, Colemak). */
const usable = (key: string) => /^[\x21-\x7e]$/u.test(key);

function physical(want: string): string | undefined {
  if (/^[0-9]$/.test(want)) return `Digit${want}`;
  return /^[a-z]$/i.test(want) ? `Key${want.toUpperCase()}` : CODES[want];
}

/**
 * Whether the key is `want`: the character the layout typed when it is printable ASCII, so
 * Dvorak's and AZERTY's letters are theirs; only when it is not (a non-Latin layout, a dead key)
 * the physical key in `want`'s US place. A punctuation key wanted with Shift also matches its US
 * place (Shift changes the character: `<` for `,` on a US layout).
 */
function keyMatches(want: string, press: KeyPress, shifted: boolean, alt: boolean): boolean {
  if (want.length > 1) return press.key === want;
  const code = physical(want);
  // With Alt the character is the layout's third level (Option on a Mac types `¡` for 1, AltGr
  // types `{` on some keys): the key's US place decides; the character only without a code.
  if (alt)
    return press.code === undefined
      ? press.key.toLowerCase() === want.toLowerCase()
      : press.code === code;
  if (usable(press.key) && press.key.toLowerCase() === want.toLowerCase()) return true;
  // A shifted punctuation key (KOBE-913: Mod+Shift+, types `<` on a US layout): its US place.
  if (usable(press.key) && !(shifted && /^[^a-z]$/i.test(want))) return false;
  return code !== undefined && press.code === code;
}

/**
 * Whether `press` is `shortcut` on this platform. `Mod` is Cmd on macOS (Ctrl must be up) and
 * Ctrl elsewhere (Meta must be up); Alt must match exactly (never part of a CE23 key; the split's
 * keys are Mod+Alt chords, KOBE-919). Shift must match exactly (Cmd+Shift+[ stays the browser's
 * previous tab), except for `/` and `?`, which some layouts type with Shift: there the character
 * itself decides.
 */
export function matchesShortcut(shortcut: string, press: KeyPress, mac: boolean): boolean {
  const keys = shortcut.split("+");
  const key = keys.at(-1) ?? "";
  const mod = keys.includes("Mod");
  const shift = keys.includes("Shift");
  const alt = keys.includes("Alt");
  if (press.altKey !== alt) return false;
  if (alt && press.altGraph === true) return false;
  const [wantMeta, wantCtrl] = mod ? (mac ? [true, false] : [false, true]) : [false, false];
  if (press.metaKey !== wantMeta || press.ctrlKey !== wantCtrl) return false;
  const shiftFree = SHIFT_FREE.has(key) && usable(press.key);
  if (!shiftFree && press.shiftKey !== shift) return false;
  return keyMatches(key, press, shift, alt);
}

/**
 * A command's keys as shown: the alias first where there is one (New conversation's Mod+Shift+O
 * works in every tab; Mod+N only in an installed app), then its CE23 shortcut.
 */
export function shortcutsOf(cmd: RegisteredCommand): readonly string[] {
  return [cmd.alias, cmd.shortcut].filter((k): k is string => k !== undefined);
}

const KEYED = COMMANDS.filter((c) => shortcutsOf(c).length > 0);

/** The registry command `press` names, and which of its keys it is. */
export function matchedShortcut(
  press: KeyPress,
  mac: boolean,
): { readonly id: CommandId; readonly shortcut: string } | null {
  for (const c of KEYED) {
    const shortcut = shortcutsOf(c).find((k) => matchesShortcut(k, press, mac));
    if (shortcut !== undefined) return { id: c.id, shortcut };
  }
  return null;
}

/**
 * Outside macOS, a Ctrl+Alt press that typed a printable character other than the shortcut's key
 * is AltGr typing on a layout that does not report AltGraph: in a text field it is text, not
 * `shortcut` (KOBE-919 review). On macOS Cmd+Option never types.
 */
export function altGrTyping(press: KeyPress, shortcut: string, mac: boolean): boolean {
  if (mac || !press.altKey || !press.ctrlKey || !shortcut.split("+").includes("Alt")) return false;
  const want = shortcut.split("+").at(-1) ?? "";
  return [...press.key].length === 1 && press.key.toLowerCase() !== want.toLowerCase();
}

/** The registry command whose shortcut (or alias) `press` is, if any. */
export function shortcutCommand(press: KeyPress, mac: boolean): CommandId | null {
  return matchedShortcut(press, mac)?.id ?? null;
}

/** Where the press happened, as far as the rules below care. */
export interface PressPlace {
  /** An input, textarea, select or editable element has the focus. */
  readonly editing: boolean;
  /** That field is the conversation's message box. */
  readonly composer: boolean;
  /** A modal dialog is open (the palette, a confirm, the rail drawer, the artifact sheet). */
  readonly dialog: boolean;
  /** An IME is composing text. */
  readonly composing: boolean;
  /** An iframe (an artifact's preview) has the focus. */
  readonly frame: boolean;
}

/**
 * Whether a press of `shortcut` for `id` may run at `place`. Never while an IME composes, from an
 * iframe (an artifact's preview: sandboxed and cross-origin, so its keys normally never reach the
 * page) or over a modal dialog. A bare key (`?`) never runs from a text field: it is typing. From
 * the message box, where the focus usually is, every Mod chord runs (none of them edits text);
 * from any other field (the search, an edit box) only the palette.
 */
export function shortcutAllowed(id: CommandId, place: PressPlace, shortcut: string): boolean {
  if (place.composing || place.frame || place.dialog) return false;
  if (!place.editing) return true;
  if (!shortcut.startsWith("Mod+")) return false;
  return place.composer || id === "command-palette";
}

/** The CE23 shortcut of `id` (all twelve have one). */
export function shortcutOf(id: CommandId): string {
  return command(id).shortcut ?? "";
}
