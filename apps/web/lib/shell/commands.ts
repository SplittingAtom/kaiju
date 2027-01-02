import {
  AppWindowIcon,
  CopyPlusIcon,
  HistoryIcon,
  Columns2Icon,
  ArrowLeftRightIcon,
  SquareSplitVerticalIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  AtSignIcon,
  BellIcon,
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  BrainCircuitIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  CircleUserIcon,
  CircleXIcon,
  CommandIcon,
  ClipboardCopyIcon,
  CopyIcon,
  CpuIcon,
  CornerDownRightIcon,
  DownloadIcon,
  EllipsisIcon,
  EllipsisVerticalIcon,
  ExternalLinkIcon,
  FilesIcon,
  FolderDownIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPlusIcon,
  FolderKanbanIcon,
  FoldersIcon,
  FolderUpIcon,
  LinkIcon,
  GitBranchIcon,
  GitBranchPlusIcon,
  GitCommitHorizontalIcon,
  GitForkIcon,
  InfoIcon,
  GripVerticalIcon,
  KeyboardIcon,
  MessagesSquareIcon,
  MicIcon,
  MoveHorizontalIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PanelRightCloseIcon,
  PanelRightIcon,
  PanelRightOpenIcon,
  PaperclipIcon,
  PauseIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlayIcon,
  PlusIcon,
  RatioIcon,
  RefreshCcwDotIcon,
  RefreshCwIcon,
  ScanIcon,
  SearchIcon,
  ServerCogIcon,
  SettingsIcon,
  Share2Icon,
  ShrinkIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SquareIcon,
  SquarePenIcon,
  SunIcon,
  TextCursorInputIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Trash2Icon,
  Undo2Icon,
  UsersIcon,
  WandSparklesIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  UnlinkIcon,
} from "lucide-react";
import { consoleHref } from "../admin/nav/paths";
import type { ConsoleKind } from "../admin/nav/types";

/**
 * The command registry (CE13, KOBE-203): every navigation and action icon in the chat shell is one
 * entry here, rendered by `IconAction` (`components/shell/icon-action.tsx`). The `/` menu (CE22,
 * KOBE-224) and the palette (CE23, KOBE-225) read the same list later.
 *
 * Handlers: a navigation command carries its `href`. The others are bound where they render
 * (assistant-ui's action-bar and thread-list primitives own copy, edit, regenerate, rename, Trash),
 * because they act on the message or thread on screen. A component that owns an action also
 * publishes its binding (`MenuBinding`: handler, blocker, argument choices) with
 * `useBindCommands` (`components/shell/command-bindings.tsx`); the `/` menu (KOBE-224) and the
 * palette (KOBE-225) run those same bindings. A command with a `slash` word is offered there.
 */

/**
 * Where the command's icon sits. `thread`: the conversation's own chrome (banner, jump pill).
 * `thread-menu` and `file-menu`: the items of the rail's row menus (KOBE-292, `ActionMenu`), in
 * registry order; a row binds the ones it offers (`lib/shell/menu.ts`).
 */
export type CommandScope =
  | "bar"
  | "rail"
  | "thread"
  | "message"
  | "composer"
  | "artifact"
  | "thread-menu"
  | "file-menu"
  /** A folder node's ⋯ menu in the Threads panel's tree (KOBE-536, TF7). */
  | "folder-menu"
  /** The conversation title line's Split menu (split conversations SC-B, KOBE-917). */
  | "split-menu"
  /**
   * An item of the bar's profile (avatar) menu (KOBE-843): a text link with the command's icon,
   * rendered by `ProfileMenu`, not an icon of its own in the bar.
   */
  | "profile-menu"
  /** Keyboard and palette only (CE23, KOBE-225): no icon of its own on screen. */
  | "app";

/** What availability depends on; grows with the palette (thread state, selection). */
export interface CommandContext {
  /** The consoles the server opens to the caller (`useOpenConsoles`). */
  readonly consoles: readonly ConsoleKind[];
}

export interface Command {
  readonly id: string;
  /** The tooltip and the accessible label (a call site may add the object: "Rename Budget"). */
  readonly name: string;
  readonly icon: LucideIcon;
  readonly scope: CommandScope;
  /** Bar links render in two navs: the member's areas and the consoles. */
  readonly group?: "areas" | "consoles";
  /** CE23 notation: `Mod` is Cmd on macOS and Ctrl elsewhere, e.g. `Mod+Shift+F`. */
  readonly shortcut?: string;
  /** A second key for the same command, where browsers keep the first (Mod+N, a new window). */
  readonly alias?: string;
  /** Navigation commands: where they go. */
  readonly href?: string;
  /** Absent means always available. */
  readonly available?: (ctx: CommandContext) => boolean;
  /** Its word in the `/` menu (CE22, KOBE-224): one lowercase word, unique in the registry. */
  readonly slash?: string;
  /** The argument it takes after its `/` word (its binding's `choices`), named for the menu. */
  readonly arg?: string;
  /**
   * The argument may be left out: the bare `/` word runs the binding's `onSelect` (`/learn`), and
   * its choices are listed only after a space (`/learn all`).
   */
  readonly argOptional?: boolean;
  /** Offered to a reader of a shared thread (KOBE-221): it changes nothing of the owner's. */
  readonly readOnlySafe?: boolean;
  /**
   * Listed in the palette (CE23, KOBE-225) although it has no `/` word, shortcut or href: an
   * action of the whole app rather than of one row or message (the theme).
   */
  readonly palette?: boolean;
}

/**
 * The CE23 shortcuts are bound (KOBE-225, `components/shell/shortcut-keys.tsx`), so tooltips show
 * them. Kept as a switch so a surface without the key handlers could turn them off again.
 */
export const SHORTCUTS_BOUND = true;

const LIST = [
  // The profile menu (KOBE-843): My memory and My schedules moved there from the bar.
  {
    id: "my-memory",
    name: "My memory",
    icon: BrainIcon,
    scope: "profile-menu",
    href: "/me/memory",
    slash: "memory",
    readOnlySafe: true,
  },
  {
    id: "my-schedules",
    name: "My schedules",
    icon: CalendarClockIcon,
    scope: "profile-menu",
    href: "/me/schedules",
    slash: "schedules",
    readOnlySafe: true,
  },
  // Bar: the member's areas, the consoles, notifications, profile.
  {
    id: "my-agents",
    group: "areas",
    name: "Agents",
    icon: BotIcon,
    scope: "bar",
    href: "/agents",
    slash: "agents",
    readOnlySafe: true,
  },
  // The Skills page (KOBE-321, SK9): Catalog, Team, Mine and the Workbench.
  {
    id: "skills",
    group: "areas",
    name: "Skills",
    icon: WandSparklesIcon,
    scope: "bar",
    href: "/me/skills",
    slash: "skills",
    readOnlySafe: true,
  },
  // On the rail's top line since KOBE-419 (team admins only); the palette still lists it.
  {
    id: "team-console",
    group: "consoles",
    name: "Team console",
    icon: UsersIcon,
    scope: "rail",
    href: consoleHref("team"),
    available: (ctx) => ctx.consoles.includes("team"),
  },
  {
    id: "site-console",
    group: "consoles",
    name: "Site console",
    icon: ServerCogIcon,
    scope: "bar",
    href: consoleHref("site"),
    available: (ctx) => ctx.consoles.includes("site"),
  },
  // KOBE-616: the Kaiju guide, a page of its own (same tab); agents read it at /llms.txt.
  {
    id: "docs",
    name: "Docs",
    icon: BookOpenIcon,
    scope: "bar",
    href: "/docs",
    readOnlySafe: true,
  },
  { id: "notifications", name: "Notifications", icon: BellIcon, scope: "bar" },
  { id: "profile", name: "Profile", icon: CircleUserIcon, scope: "bar" },
  // KOBE-282: flips light/dark; a toggle (aria-pressed while dark). The call site shows the
  // current theme's icon, sun or moon.
  {
    id: "theme",
    name: "Dark theme",
    icon: SunIcon,
    scope: "bar",
    palette: true,
    readOnlySafe: true,
  },
  // Opens and focuses the Workspace Rail's My Files section (KOBE-1129, WR-7): its key, the
  // palette and `/files`. The bar's Files button went with row two (KOBE-418).
  {
    id: "files",
    name: "Open My Files",
    icon: FolderIcon,
    scope: "app",
    shortcut: "Mod+Shift+F",
    slash: "files",
    readOnlySafe: true,
  },
  // Opens and focuses the Workspace Rail's first app section (KOBE-1129, WR-7; KOBE-844 before):
  // its key and the palette. Bound by the rail, which knows the apps; the palette also lists
  // "Open <app>" for each app section.
  {
    id: "browse-apps",
    name: "Browse apps",
    icon: AppWindowIcon,
    scope: "app",
    shortcut: "Mod+Shift+X",
    readOnlySafe: true,
  },
  // CE12 (KOBE-208): opens or closes every reasoning block and tool card: its key and the palette.
  // On screen each answer has its own toggle (answer-detail, KOBE-418).
  {
    id: "detail",
    name: "Show all details",
    icon: ChevronsUpDownIcon,
    scope: "app",
    shortcut: "Mod+Shift+D",
    readOnlySafe: true,
  },
  // Compact now (CE15, B9 KOBE-213): beside the context gauge at red, and beside the latest
  // answer's thumbs down (KOBE-418, labelled "Compact now"); opens the dialog (optional focus).
  // Enabled only while the thread is idle.
  {
    id: "compact-thread",
    name: "Compact this thread",
    icon: ShrinkIcon,
    scope: "thread",
    slash: "compact",
  },
  // The conversation's model (D30): the model picker's choices, bound by `ModelPicker`.
  {
    id: "choose-model",
    name: "Model for this conversation",
    icon: CpuIcon,
    scope: "thread",
    slash: "model",
    arg: "model",
  },
  // KOBE-450 (Pi's /thinking, /session, /export): the thinking picker's levels, bound by
  // `useModelPicker`; this conversation's details and usage; its Markdown download (the owner's).
  {
    id: "choose-thinking",
    name: "Thinking level for this conversation",
    icon: BrainIcon,
    scope: "thread",
    slash: "thinking",
    arg: "level",
  },
  {
    id: "thread-info",
    name: "This conversation's details and usage",
    icon: InfoIcon,
    scope: "thread",
    slash: "session",
    readOnlySafe: true,
  },
  {
    id: "export-thread",
    name: "Download this conversation as Markdown",
    icon: DownloadIcon,
    scope: "thread",
    slash: "export",
  },
  // Rail.
  {
    id: "new-thread",
    name: "New conversation",
    icon: SquarePenIcon,
    scope: "rail",
    shortcut: "Mod+N",
    alias: "Mod+Shift+O",
    slash: "new",
    readOnlySafe: true,
  },
  {
    id: "toggle-rail",
    name: "Collapse the Workspace Rail",
    icon: PanelLeftCloseIcon,
    scope: "rail",
    shortcut: "Mod+B",
    readOnlySafe: true,
  },
  // The Workspace Rail's top line (KOBE-419, KOBE-453): the Threads panel over the workspace. The
  // Files panel toggle went with the accordion (KOBE-1129, WR-6).
  { id: "rail-threads", name: "Threads panel", icon: MessagesSquareIcon, scope: "rail" },
  // The collapsed Workspace Rail (48 px): expand at its top (where the expanded rail's collapse
  // sits), new thread (above), threads, then one icon per section (WR-8); each expands it.
  {
    id: "expand-rail",
    name: "Expand the Workspace Rail",
    icon: PanelLeftOpenIcon,
    scope: "rail",
    readOnlySafe: true,
  },
  { id: "show-threads", name: "Show threads", icon: MessagesSquareIcon, scope: "rail" },
  // The collapsed strip's section icons (KOBE-1129, WR-8): each expands the Workspace Rail with its
  // section open and focused. An app's icon is named for the app ("Show Lakehouse picker").
  { id: "show-projects", name: "Show Projects", icon: FolderKanbanIcon, scope: "rail" },
  { id: "show-shared-folders", name: "Show Shared Folders", icon: FoldersIcon, scope: "rail" },
  { id: "show-files", name: "Show My Files", icon: FolderIcon, scope: "rail" },
  { id: "show-memory", name: "Show Agent Notes", icon: BrainIcon, scope: "rail" },
  { id: "show-apps", name: "Show apps", icon: AppWindowIcon, scope: "rail" },
  // An app section's header actions (WR-9): load the app again; open it in the canvas.
  { id: "reload-app", name: "Reload", icon: RefreshCwIcon, scope: "rail" },
  { id: "open-app-full", name: "Open full", icon: PanelRightOpenIcon, scope: "rail" },
  // Under 768 px the Workspace Rail is a drawer the bar opens (CE8, KOBE-201).
  { id: "open-rail", name: "Show the Workspace Rail", icon: PanelLeftOpenIcon, scope: "rail" },
  { id: "refresh-files", name: "Refresh files", icon: RefreshCwIcon, scope: "rail" },
  // The gear beside the Files panel's Projects heading (KOBE-844): the projects page. Its href is
  // passed where it renders, so it stays out of the palette (the bar's areas are listed there).
  { id: "manage-projects", name: "Manage projects", icon: SettingsIcon, scope: "rail" },
  { id: "manage-folders", name: "Manage shared folders", icon: SettingsIcon, scope: "rail" },
  // The + of the Projects and Shared Folders sections (KOBE-1204, UI4): each creates its own type.
  { id: "new-project", name: "New project", icon: PlusIcon, scope: "rail" },
  { id: "new-shared-folder", name: "New shared folder", icon: PlusIcon, scope: "rail" },
  // A thread row's ⋯ menu button (KOBE-292; the call site names the thread: "Actions for Budget").
  { id: "thread-row-actions", name: "Thread actions", icon: EllipsisIcon, scope: "rail" },
  // Trash rows keep their two icons.
  { id: "restore-thread", name: "Restore", icon: ArchiveRestoreIcon, scope: "rail" },
  { id: "delete-thread", name: "Delete forever", icon: CircleXIcon, scope: "rail" },
  { id: "export-threads", name: "Export my conversations", icon: DownloadIcon, scope: "rail" },
  // A Files row's ⋯ menu button (the call site names the file: "Actions for report.csv").
  { id: "file-row-actions", name: "File actions", icon: EllipsisIcon, scope: "rail" },
  // The thread row's menu (KOBE-292), in menu order. Copy: the branch on screen as Markdown.
  // Regenerate (with): the thread's last answer. Pin, Archive and Move (CE19, KOBE-220): a row
  // binds Pin or Unpin, Archive or Unarchive; Move lists the projects as a submenu.
  {
    id: "copy-thread",
    name: "Copy",
    icon: CopyIcon,
    scope: "thread-menu",
    slash: "copy",
    readOnlySafe: true,
  },
  {
    id: "regenerate-thread",
    name: "Regenerate",
    icon: RefreshCwIcon,
    scope: "thread-menu",
    slash: "regenerate",
  },
  {
    id: "regenerate-thread-with",
    name: "Regenerate with",
    icon: RefreshCcwDotIcon,
    scope: "thread-menu",
    slash: "regenerate-with",
    arg: "model",
  },
  { id: "pin-thread", name: "Pin", icon: PinIcon, scope: "thread-menu", slash: "pin" },
  { id: "unpin-thread", name: "Unpin", icon: PinOffIcon, scope: "thread-menu", slash: "unpin" },
  {
    id: "move-thread",
    name: "Move to project",
    icon: FolderInputIcon,
    scope: "thread-menu",
    slash: "move",
    arg: "project",
  },
  // Save to folder (KOBE-536, TF8): a submenu of the team's folders; readers may file too (TF3).
  {
    id: "save-to-folder",
    name: "Save to folder",
    icon: FolderDownIcon,
    scope: "thread-menu",
    slash: "folder",
    arg: "folder",
    readOnlySafe: true,
  },
  {
    id: "archive-thread",
    name: "Archive",
    icon: ArchiveIcon,
    scope: "thread-menu",
    slash: "archive",
  },
  {
    id: "unarchive-thread",
    name: "Unarchive",
    icon: ArchiveRestoreIcon,
    scope: "thread-menu",
    slash: "unarchive",
  },
  // Share (CE20, KOBE-221): a submenu of scopes (only you, the project's members, the team).
  {
    id: "share-thread",
    name: "Share",
    icon: Share2Icon,
    scope: "thread-menu",
    slash: "share",
    arg: "with",
  },
  // Skills from a conversation (KOBE-322, SK10): a Workbench thread with skill-creator and this
  // conversation attached read-only; then Save to Workbench brings /workspace/skills/<name>/ in.
  {
    id: "skill-from-thread",
    name: "Make a skill from this",
    icon: WandSparklesIcon,
    scope: "thread-menu",
    slash: "skill",
    readOnlySafe: true,
  },
  // Agents from a conversation (KOBE-1034, agent builder 5.4): agent-creator in this conversation.
  {
    id: "agent-in-thread",
    name: "Build an agent",
    icon: BotIcon,
    scope: "thread-menu",
    slash: "agent",
    readOnlySafe: true,
  },
  {
    id: "agent-from-thread",
    name: "Make an agent from this conversation",
    icon: BotIcon,
    scope: "thread-menu",
    slash: "agentfromthis",
    readOnlySafe: true,
  },
  {
    id: "save-skill-to-workbench",
    name: "Save skill to Workbench",
    icon: FolderInputIcon,
    scope: "thread-menu",
    slash: "saveskill",
    arg: "skill",
  },
  // In the Threads panel (KOBE-614): "Files (N)…" opens the list of the files the thread used, the
  // keyboard and screen-reader way to what the lines draw; the row binds it only with links.
  { id: "thread-files", name: "Files", icon: FilesIcon, scope: "thread-menu" },
  // Split conversations (SC-B, KOBE-917): the row's thread in the second pane.
  {
    id: "open-thread-in-split",
    name: "Open in split",
    icon: SquareSplitVerticalIcon,
    scope: "thread-menu",
  },
  // Delete moves the thread to Trash (D18): undoable, so no confirm (Delete forever asks).
  { id: "trash-thread", name: "Delete", icon: Trash2Icon, scope: "thread-menu" },
  // A folder node's menu in the Threads panel's tree (KOBE-536, TF7); the button names the folder.
  { id: "folder-node-actions", name: "Folder actions", icon: EllipsisIcon, scope: "rail" },
  { id: "rename-folder", name: "Rename", icon: PencilIcon, scope: "folder-menu" },
  { id: "new-subfolder", name: "New folder inside", icon: FolderPlusIcon, scope: "folder-menu" },
  { id: "move-folder", name: "Move to…", icon: FolderInputIcon, scope: "folder-menu" },
  { id: "delete-folder", name: "Delete", icon: Trash2Icon, scope: "folder-menu" },
  // A Files row's menu (KOBE-292). Rename (also F2 in the tree) and Move to… (the keyboard way to
  // move, beside drag and drop) use the workspace move API (KOBE-304).
  { id: "open-file", name: "Open", icon: ExternalLinkIcon, scope: "file-menu" },
  // The keyboard way to drag a file onto the composer (KOBE-374): an @file mention (KOBE-223).
  { id: "mention-file", name: "Mention in message", icon: AtSignIcon, scope: "file-menu" },
  { id: "download-file", name: "Download", icon: DownloadIcon, scope: "file-menu" },
  // A text file's History (KOBE-877, html-iteration HI6): opens the file with its versions.
  { id: "file-history", name: "History", icon: HistoryIcon, scope: "file-menu" },
  { id: "rename-file", name: "Rename", icon: PencilIcon, scope: "file-menu" },
  { id: "move-file", name: "Move to…", icon: FolderInputIcon, scope: "file-menu" },
  { id: "copy-file-path", name: "Copy path", icon: ClipboardCopyIcon, scope: "file-menu" },
  // The threads that read or wrote the file (KOBE-612, TFM4): "Used in (N threads)", a submenu.
  { id: "file-used-in", name: "Used in", icon: MessagesSquareIcon, scope: "file-menu" },
  // A My files folder becomes a project (KOBE-586, PF1): team admins and contributors only.
  {
    id: "promote-to-project",
    name: "Promote to project…",
    icon: FolderKanbanIcon,
    scope: "file-menu",
  },
  // The same folder becomes a shared folder (KOBE-1205, Shared Folders SF5).
  {
    id: "share-with-workspace",
    name: "Share with workspace…",
    icon: FoldersIcon,
    scope: "file-menu",
  },
  // A file or folder of My files goes to a shared folder that exists (KOBE-1206, UI7): a drop's dialog.
  {
    id: "add-to-shared-folder",
    name: "Add to shared folder…",
    icon: FolderUpIcon,
    scope: "file-menu",
  },
  { id: "delete-file", name: "Delete", icon: Trash2Icon, scope: "file-menu" },
  // A memory note's copy as an ordinary file of My files (KOBE-1056, MN-6): on the note's tab and
  // its ⋯ menu in the Workspace Rail's Agent Notes section.
  { id: "copy-note-to-files", name: "Copy to My files", icon: CopyPlusIcon, scope: "file-menu" },
  // A project's work (Workspaces CM8, FP1, FP4; KOBE-581): on a mounted project's row in Files
  // and on a project's header in the Threads panel, for editors and up.
  { id: "checkout-project", name: "Check out to edit", icon: PencilIcon, scope: "file-menu" },
  { id: "commit-project", name: "Commit…", icon: GitCommitHorizontalIcon, scope: "file-menu" },
  { id: "update-project", name: "Update", icon: RefreshCwIcon, scope: "file-menu" },
  { id: "discard-project", name: "Discard", icon: Undo2Icon, scope: "file-menu" },
  {
    id: "open-project-page",
    name: "Open project page",
    icon: FolderKanbanIcon,
    scope: "file-menu",
  },
  // For members who can create one; never on a Repo (KOBE-1205, SF6).
  {
    id: "copy-project-to-folder",
    name: "Copy to a new shared folder…",
    icon: CopyPlusIcon,
    scope: "file-menu",
  },
  // A shared folder's row in the Workspace Rail (KOBE-1204).
  { id: "open-folder-page", name: "Open folder page", icon: FoldersIcon, scope: "file-menu" },
  // ... to and from the conversation on screen, or the new one (KOBE-1209).
  {
    id: "attach-folder-here",
    name: "Attach to this conversation",
    icon: LinkIcon,
    scope: "file-menu",
  },
  {
    id: "detach-folder-here",
    name: "Detach from this conversation",
    icon: UnlinkIcon,
    scope: "file-menu",
  },
  // Repos (KOBE-768, workspace-git G16, G19): on a project's row in Files. The host link's label
  // names the host ("Open on github.com"); Convert to repo… for owners and Workspace admins.
  { id: "open-repo-on-host", name: "Open on the host", icon: ExternalLinkIcon, scope: "file-menu" },
  { id: "repo-details", name: "Repo details…", icon: GitBranchIcon, scope: "file-menu" },
  { id: "convert-to-repo", name: "Convert to repo…", icon: GitBranchIcon, scope: "file-menu" },
  // A project the conversation is not in (KOBE-590, FP4): on its row in the Files panel.
  {
    id: "new-conversation-in-project",
    name: "New conversation in this project",
    icon: SquarePenIcon,
    scope: "file-menu",
  },
  {
    id: "move-conversation-here",
    name: "Move this conversation here",
    icon: FolderInputIcon,
    scope: "file-menu",
  },
  // The conversation's chrome. Rename: the pencil beside the header's title (KOBE-292).
  { id: "rename-thread", name: "Rename", icon: PencilIcon, scope: "thread", slash: "rename" },
  { id: "open-project", name: "Project", icon: FolderKanbanIcon, scope: "thread" },
  // A new conversation's project (KOBE-588, NC2): the icon beside the header's title, and the
  // palette's "Choose the project for this conversation" with the projects as its choices.
  {
    id: "draft-project",
    name: "Project for this conversation",
    icon: FolderKanbanIcon,
    scope: "thread",
    palette: true,
  },
  // Beside the composer (KOBE-1209, AT2): the shared folders the conversation's agent can read.
  {
    id: "attached-folders",
    name: "Shared folders for this conversation",
    icon: FoldersIcon,
    scope: "thread",
    palette: true,
  },
  { id: "jump-to-latest", name: "Jump to latest", icon: ArrowDownIcon, scope: "thread" },
  // Closes a notice banner (retention, a file that left the workspace).
  { id: "dismiss-notice", name: "Dismiss", icon: XIcon, scope: "thread" },
  // Under 768 px the bar ends in this menu: search, areas, profile (CE8).
  { id: "thread-menu", name: "Menu", icon: EllipsisVerticalIcon, scope: "thread" },
  // Message actions.
  { id: "copy", name: "Copy", icon: CopyIcon, scope: "message" },
  // The last user message's Edit shows the shortcut of `edit-last-message` (KOBE-225).
  { id: "edit", name: "Edit", icon: PencilIcon, scope: "message" },
  { id: "regenerate", name: "Regenerate", icon: RefreshCwIcon, scope: "message" },
  // Regenerate's split half (CE17, KOBE-217): the team's models to regenerate with.
  { id: "regenerate-with", name: "Regenerate with…", icon: ChevronDownIcon, scope: "message" },
  // `/fork` forks at the thread's last answer (KOBE-224); a reader may fork a shared thread.
  {
    id: "fork-thread",
    name: "Fork to a new thread",
    icon: GitForkIcon,
    scope: "message",
    slash: "fork",
    readOnlySafe: true,
  },
  // Answer feedback (KOBE-275): each member rates for themselves, a reader of a shared thread too.
  { id: "rate-up", name: "Good answer", icon: ThumbsUpIcon, scope: "message", readOnlySafe: true },
  {
    id: "rate-down",
    name: "Bad answer",
    icon: ThumbsDownIcon,
    scope: "message",
    readOnlySafe: true,
  },
  // One answer's reasoning and tool cards (KOBE-418), beside Fork; a toggle (aria-pressed).
  {
    id: "answer-detail",
    name: "Show details",
    icon: ChevronsUpDownIcon,
    scope: "message",
    readOnlySafe: true,
  },
  // Memory Workbench (KOBE-958, MW-9): My memory › Workbench started from this answer's message.
  { id: "why-memories", name: "Why these memories?", icon: BrainIcon, scope: "message" },
  // The branch picker's arrows; the palette runs them on the focused message (CT4, KOBE-546).
  {
    id: "previous-branch",
    name: "Previous version",
    icon: ChevronLeftIcon,
    scope: "message",
    palette: true,
    readOnlySafe: true,
  },
  {
    id: "next-branch",
    name: "Next version",
    icon: ChevronRightIcon,
    scope: "message",
    palette: true,
    readOnlySafe: true,
  },
  // CT8 (KOBE-546): the next message continues from this answer (an answer's hover action).
  {
    id: "continue-from-here",
    name: "Continue from here",
    icon: GitBranchPlusIcon,
    scope: "message",
    palette: true,
  },
  // CT10 (KOBE-547): the branch picker's Compare and the tree's "Compare with…".
  {
    id: "compare-versions",
    name: "Compare versions",
    icon: Columns2Icon,
    scope: "message",
    palette: true,
    readOnlySafe: true,
  },
  // CT4 (KOBE-546): the header's "⑂ Tree"; the palette only, no global chord (Q29).
  {
    id: "conversation-tree",
    name: "Conversation tree",
    icon: GitForkIcon,
    scope: "thread",
    palette: true,
    readOnlySafe: true,
  },
  { id: "copy-code", name: "Copy code", icon: CopyIcon, scope: "message" },
  { id: "open-artifact", name: "Open artifact", icon: PanelRightOpenIcon, scope: "message" },
  // Composer. The + menu (KOBE-451) holds Attach files, Connectors, Memory and Skills (KOBE-975).
  { id: "plus-menu", name: "Add to your message", icon: PlusIcon, scope: "composer" },
  { id: "attach", name: "Attach files", icon: PaperclipIcon, scope: "composer" },
  // A narrow composer folds its Agent, Model and Thinking selectors into this menu (KOBE-418).
  {
    id: "conversation-settings",
    name: "Agent and model",
    icon: SlidersHorizontalIcon,
    scope: "composer",
  },
  // Learn from this chat (KOBE-395, SM12, Q8): the + menu's Memory › Learn from this chat.
  // `/learn` and Mod+Shift+L read what is new since the last pass; `/learn all` rescans the chat.
  {
    id: "learn",
    name: "Learn from this chat",
    icon: BrainCircuitIcon,
    scope: "composer",
    shortcut: "Mod+Shift+L",
    slash: "learn",
    arg: "range",
    argOptional: true,
  },
  { id: "dictate", name: "Dictate", icon: MicIcon, scope: "composer" },
  { id: "send", name: "Send", icon: ArrowUpIcon, scope: "composer" },
  {
    id: "stop",
    name: "Stop",
    icon: SquareIcon,
    scope: "composer",
    shortcut: "Mod+.",
    slash: "stop",
  },
  // The steering panel above the input (CE10, KOBE-206): bound in the composer while a run is on.
  {
    id: "steer",
    name: "Steer now",
    icon: CornerDownRightIcon,
    scope: "composer",
    shortcut: "Mod+Shift+Enter",
  },
  // KOBE-1171 (AU-14): the agent's question card never takes the focus; this jumps to it.
  {
    id: "go-to-question",
    name: "Go to the agent's question",
    icon: MessageCircleQuestionIcon,
    scope: "composer",
    shortcut: "Mod+Alt+A",
  },
  { id: "pause-queue", name: "Pause the queue", icon: PauseIcon, scope: "composer" },
  { id: "resume-queue", name: "Resume queue", icon: PlayIcon, scope: "composer" },
  // Mod+Shift+E, and Up arrow in an empty composer (CE23, KOBE-225): the last sent message.
  {
    id: "edit-last-message",
    name: "Edit your last message",
    icon: PencilIcon,
    scope: "composer",
    shortcut: "Mod+Shift+E",
  },
  { id: "move-queued", name: "Move queued message", icon: GripVerticalIcon, scope: "composer" },
  { id: "delete-queued", name: "Delete queued message", icon: XIcon, scope: "composer" },
  // Canvas.
  {
    id: "artifact-previous",
    name: "Previous version",
    icon: ChevronLeftIcon,
    scope: "artifact",
  },
  { id: "artifact-next", name: "Next version", icon: ChevronRightIcon, scope: "artifact" },
  { id: "artifact-download", name: "Download", icon: DownloadIcon, scope: "artifact" },
  { id: "artifact-close", name: "Close artifact", icon: XIcon, scope: "artifact" },
  // Add to project (KOBE-585): the owner copies an artifact or a file into a project.
  { id: "add-to-project", name: "Add to project…", icon: FolderPlusIcon, scope: "artifact" },
  // The PDF and image viewers in a file tab (KOBE-801, KOBE-807).
  { id: "viewer-previous-page", name: "Previous page", icon: ChevronUpIcon, scope: "artifact" },
  { id: "viewer-next-page", name: "Next page", icon: ChevronDownIcon, scope: "artifact" },
  { id: "viewer-zoom-out", name: "Zoom out", icon: ZoomOutIcon, scope: "artifact" },
  { id: "viewer-zoom-in", name: "Zoom in", icon: ZoomInIcon, scope: "artifact" },
  { id: "viewer-fit-width", name: "Fit to width", icon: MoveHorizontalIcon, scope: "artifact" },
  { id: "viewer-fit-page", name: "Fit page", icon: ScanIcon, scope: "artifact" },
  { id: "viewer-actual-size", name: "Actual size", icon: RatioIcon, scope: "artifact" },
  { id: "viewer-find", name: "Find in document", icon: SearchIcon, scope: "artifact" },
  { id: "viewer-find-previous", name: "Previous match", icon: ArrowUpIcon, scope: "artifact" },
  { id: "viewer-find-next", name: "Next match", icon: ArrowDownIcon, scope: "artifact" },
  { id: "viewer-find-close", name: "Close find", icon: XIcon, scope: "artifact" },
  // A My area page beside the thread (CE4, KOBE-424) closes; the conversation stays.
  { id: "area-close", name: "Close the panel", icon: XIcon, scope: "artifact" },
  // The artifact sheet (under 820 px) goes back to the conversation; its tabs stay open.
  { id: "artifact-back", name: "Back to the conversation", icon: ArrowLeftIcon, scope: "artifact" },
  // Hides the column (its tabs stay) or shows it again; opens the newest artifact when none is.
  {
    id: "toggle-artifacts",
    name: "Show or hide the canvas",
    icon: PanelRightIcon,
    scope: "artifact",
    shortcut: "Mod+Shift+A",
    readOnlySafe: true,
  },
  // KOBE-913: the canvas folds to a strip on its left edge, the conversation to one on
  // the window's right edge (820 px and up, with something open in the canvas). Each
  // command is one toggle (its binding names the state); the expand icons sit on the strips.
  {
    id: "collapse-artifacts",
    name: "Collapse the canvas",
    icon: PanelLeftCloseIcon,
    scope: "artifact",
    shortcut: "Mod+Shift+,",
    readOnlySafe: true,
  },
  {
    id: "expand-artifacts",
    name: "Expand the canvas",
    icon: PanelLeftOpenIcon,
    scope: "artifact",
    readOnlySafe: true,
  },
  {
    id: "collapse-conversation",
    name: "Collapse the conversation",
    icon: PanelRightCloseIcon,
    scope: "thread",
    shortcut: "Mod+Shift+.",
    readOnlySafe: true,
  },
  {
    id: "expand-conversation",
    name: "Expand the conversation",
    icon: PanelRightOpenIcon,
    scope: "thread",
    readOnlySafe: true,
  },
  // Split conversations (SC-C, KOBE-918): a pane of two collapses to a strip on the right.
  // Its key (KOBE-919) collapses the focused pane, or opens it again from its strip.
  {
    id: "collapse-pane",
    name: "Collapse this conversation",
    icon: PanelRightCloseIcon,
    scope: "thread",
    shortcut: "Mod+Alt+.",
    readOnlySafe: true,
  },
  // Split conversations (SC-B, KOBE-917): two conversations in the conversation column. The
  // title line's Split menu lists the `split-menu` commands; the palette lists them too.
  { id: "split-actions", name: "Split", icon: SquareSplitVerticalIcon, scope: "thread" },
  {
    id: "open-in-split",
    name: "Open in split",
    icon: SquareSplitVerticalIcon,
    scope: "split-menu",
    arg: "conversation",
    // KOBE-919: the key opens the palette at the conversations to choose from.
    shortcut: "Mod+Alt+\\",
    palette: true,
    readOnlySafe: true,
  },
  {
    id: "new-conversation-in-split",
    name: "New conversation in split",
    icon: SquarePenIcon,
    scope: "split-menu",
    palette: true,
    readOnlySafe: true,
  },
  {
    id: "toggle-split-arrangement",
    name: "Side by side or stacked",
    icon: Columns2Icon,
    scope: "split-menu",
    palette: true,
    readOnlySafe: true,
  },
  {
    id: "close-pane",
    name: "Close this pane",
    icon: XIcon,
    scope: "split-menu",
    shortcut: "Mod+Alt+X",
    palette: true,
    readOnlySafe: true,
  },
  // KOBE-919: the focus moves into a pane's message box (a collapsed pane opens first).
  {
    id: "focus-first-pane",
    name: "Go to the first conversation",
    icon: TextCursorInputIcon,
    scope: "thread",
    shortcut: "Mod+Alt+1",
    readOnlySafe: true,
  },
  {
    id: "focus-second-pane",
    name: "Go to the second conversation",
    icon: TextCursorInputIcon,
    scope: "thread",
    shortcut: "Mod+Alt+2",
    readOnlySafe: true,
  },
  // Below 820 px one pane is on screen: the title line's switch shows the other.
  {
    id: "switch-pane",
    name: "Show the other conversation",
    icon: ArrowLeftRightIcon,
    scope: "thread",
    palette: true,
    readOnlySafe: true,
  },
  // Keyboard and palette only (CE23, KOBE-225).
  {
    id: "command-palette",
    name: "Search actions, threads and files",
    icon: CommandIcon,
    scope: "app",
    shortcut: "Mod+K",
    slash: "search",
    readOnlySafe: true,
  },
  {
    id: "keyboard-shortcuts",
    name: "Keyboard shortcuts",
    icon: KeyboardIcon,
    scope: "app",
    shortcut: "?",
    slash: "shortcuts",
    readOnlySafe: true,
  },
  // KOBE-1000: the What's new dialog (the release notes since the member last looked); also in
  // the profile menu. Bound by `WhatsNew`.
  {
    id: "whats-new",
    name: "What's new",
    icon: SparklesIcon,
    scope: "app",
    palette: true,
    readOnlySafe: true,
  },
  {
    id: "previous-thread",
    name: "Previous conversation",
    icon: ChevronsLeftIcon,
    scope: "app",
    shortcut: "Mod+[",
    readOnlySafe: true,
  },
  {
    id: "next-thread",
    name: "Next conversation",
    icon: ChevronsRightIcon,
    scope: "app",
    shortcut: "Mod+]",
    readOnlySafe: true,
  },
  {
    id: "focus-composer",
    name: "Go to the message box",
    icon: TextCursorInputIcon,
    scope: "app",
    shortcut: "Mod+/",
  },
] as const satisfies readonly Command[];

export type CommandId = (typeof LIST)[number]["id"];

/** A command of this registry: its id is known to the type system. */
export type RegisteredCommand = Command & { readonly id: CommandId };

/** The command palette's own name: its search box's placeholder and the `?` sheet's row (KOBE-1149). */
export const PALETTE_NAME = "Search actions, threads, files and notes";

export const COMMANDS: readonly RegisteredCommand[] = LIST;

const BY_ID: ReadonlyMap<string, RegisteredCommand> = new Map(LIST.map((c) => [c.id, c]));

export function command(id: CommandId): RegisteredCommand {
  const found = BY_ID.get(id);
  if (!found) throw new Error(`Unknown command: ${id}`);
  return found;
}

export function isAvailable(cmd: Command, ctx: CommandContext): boolean {
  return cmd.available?.(ctx) ?? true;
}

/** The commands of one scope available in `ctx`, in registry order. */
export function commandsIn(scope: CommandScope, ctx: CommandContext): readonly RegisteredCommand[] {
  return COMMANDS.filter((c) => c.scope === scope && isAvailable(c, ctx));
}

const MAC_KEYS: Readonly<Record<string, string>> = {
  Mod: "⌘",
  Ctrl: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Escape: "Esc",
};
const OTHER_KEYS: Readonly<Record<string, string>> = { Mod: "Ctrl", Escape: "Esc" };
const ARIA_KEYS: Readonly<Record<string, string>> = { Ctrl: "Control" };

/** `Mod+Shift+F` → `["Mod", "Shift", "F"]`; a trailing `+` is the plus key itself. */
function keysOf(shortcut: string): readonly string[] {
  const keys = shortcut.split("+");
  return keys.at(-1) === "" ? [...keys.slice(0, -2), "+"] : keys;
}

/**
 * A shortcut as the platform writes it: macOS runs the symbols together (`⌘⇧F`, `⌃K`, `⇧?`),
 * other systems join names with `+` (`Ctrl+Shift+F`). `Escape` is `Esc` on both.
 */
export function formatShortcut(shortcut: string, mac: boolean): string {
  const keys = keysOf(shortcut);
  return mac
    ? keys.map((k) => MAC_KEYS[k] ?? k).join("")
    : keys.map((k) => OTHER_KEYS[k] ?? k).join("+");
}

/**
 * The `aria-keyshortcuts` value. A `Mod` shortcut names both platforms' forms (`Control+N Meta+N`),
 * so server and client render the same; any other shortcut is one value (`Control+K`, `Escape`).
 */
export function ariaKeyShortcuts(shortcut: string): string {
  const keys = keysOf(shortcut).map((k) => ARIA_KEYS[k] ?? k);
  if (!keys.includes("Mod")) return keys.join("+");
  return ["Control", "Meta"]
    .map((mod) => keys.map((k) => (k === "Mod" ? mod : k)).join("+"))
    .join(" ");
}
