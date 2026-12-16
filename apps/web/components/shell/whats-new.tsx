"use client";

import {
  groupByArea,
  latestNotes,
  notesSince,
  RELEASE_NOTES,
  seenAfter,
  type SeenChange,
  type ReleaseNote,
  type ReleaseNoteIcon,
} from "@kaiju/guide/whats-new";
import {
  ActivityIcon,
  BellIcon,
  BotIcon,
  BrainIcon,
  DatabaseIcon,
  FolderIcon,
  MessageSquareIcon,
  PlugIcon,
  SettingsIcon,
  ShieldIcon,
  SparklesIcon,
  WandSparklesIcon,
  WrenchIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSiteAccess, fetchTeamAccess } from "../../lib/admin/api/access";
import { canOpenConsole } from "../../lib/admin/nav/registry";
import { buildNumberOf } from "../../lib/build/build-info";
import { useBuildInfo } from "../../lib/build/build-info-context";
import type { LayoutPreferencesApi } from "../../lib/shell/preferences";
import { onWhatsNewRequest } from "../../lib/shell/whats-new-request";
import { BuildLine } from "../docs/build-line";
import { Button } from "../ui/button";
import { chatPortalContainer } from "../ui/chat-portal";
import { useBindCommands } from "./command-bindings";
import { InlineLink } from "./text-links";

export const WHATS_NEW_TITLE = "What's new in Kaiju";

/** The title (WN-4): "What's new in build 121226-0" when the build has a number. */
export function whatsNewTitle(number: string | null): string {
  return number === null ? WHATS_NEW_TITLE : `What's new in build ${number}`;
}
/** Opened by hand with nothing new: the latest notes, at most this many. */
export const RECENT_LIMIT = 8;

const ICONS: Record<ReleaseNoteIcon, LucideIcon> = {
  sparkles: SparklesIcon,
  zap: ZapIcon,
  shield: ShieldIcon,
  database: DatabaseIcon,
  wrench: WrenchIcon,
  message: MessageSquareIcon,
  bot: BotIcon,
  wand: WandSparklesIcon,
  plug: PlugIcon,
  brain: BrainIcon,
  folder: FolderIcon,
  settings: SettingsIcon,
  bell: BellIcon,
  activity: ActivityIcon,
};

/** How long a blocked automatic opening waits before it tries again. */
export const AUTO_OPEN_RETRY_MS = 2_000;

interface AdminAccess {
  /** null until known. */
  readonly admin: boolean | null;
  /** The access check failed: treated as a member, and admin notes are never marked seen. */
  readonly failed: boolean;
}

/**
 * Whether the caller is a Workspace or Site admin (any console they can open), asked of the
 * server only while `wanted`. Admins also see admin notes (WN-2).
 */
function useAdminAccess(wanted: boolean): AdminAccess {
  const [access, setAccess] = useState<AdminAccess>({ admin: null, failed: false });
  const asked = useRef(false);
  useEffect(() => {
    if (!wanted || asked.current) return;
    asked.current = true;
    Promise.all([fetchSiteAccess(), fetchTeamAccess()]).then(
      ([site, team]) =>
        setAccess({
          admin: (site.ok && canOpenConsole(site.data)) || (team.ok && canOpenConsole(team.data)),
          failed: !site.ok,
        }),
      () => setAccess({ admin: false, failed: true }),
    );
  }, [wanted]);
  return access;
}

/**
 * Whether an automatic opening would get in the way (review MEDIUM-2): another dialog or alert
 * dialog is open, or the member is typing (a focused text field with text in it).
 */
export function autoOpenBlocked(doc: Document = document): boolean {
  if (doc.querySelector('[role="dialog"], [role="alertdialog"]') !== null) return true;
  const active = doc.activeElement;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    return active.value.trim() !== "";
  }
  return active instanceof HTMLElement && active.isContentEditable
    ? (active.textContent ?? "").trim() !== ""
    : false;
}

interface Display {
  readonly notes: readonly ReleaseNote[];
  /** New since the member last looked (else the latest notes, opened by hand). */
  readonly fresh: boolean;
}

/**
 * The What's new dialog (KOBE-1000, WN-1..4): the release notes built into the bundle
 * (`docs/release-notes`, `@kaiju/guide/whats-new`) that are new to the member, newest first and
 * grouped by area: every member note, and for admins every admin note, the member has not seen
 * (KOBE-1010, WN-4: after that audience's mark, `last_seen_release_member` or `_admin`, and not in
 * `seen_release_notes`; `notesSince`), whatever its date. It opens by itself once after a build brings
 * such notes (waiting while another dialog is open or the member is typing), and from the
 * profile menu and the palette ("What's new"), where with nothing new it lists the latest notes.
 * Got it, Esc, the overlay and Learn more close it and record the ids it showed (`seenAfter`, which
 * keeps the list short). Nothing is stored while the preferences failed to load; an audience
 * without a mark gets only the latest batch, and only if dated after the account's creation day.
 * Rendered in the workspace only (never on sign-in or public pages).
 */
export function WhatsNew({
  layout,
  notes = RELEASE_NOTES,
}: {
  readonly layout: LayoutPreferencesApi;
  readonly notes?: readonly ReleaseNote[];
}) {
  const { preferences, loadFailed, save } = layout;
  const build = useBuildInfo();
  const [open, setOpen] = useState(false);
  const [byHand, setByHand] = useState(false);
  /** What the dialog shows; kept after closing, so the closing dialog does not change. */
  const [display, setDisplay] = useState<Display | null>(null);
  /** Seen on this page (a save does not reload the preferences). */
  const [seenNow, setSeenNow] = useState<SeenChange>({});
  const [retry, setRetry] = useState(0);
  const autoOpened = useRef(false);
  const before = useRef<Element | null>(null);
  const gotIt = useRef<HTMLButtonElement | null>(null);

  const ready = preferences !== null && loadFailed !== true;
  const lastSeenMember = seenNow.member ?? preferences?.lastSeenReleaseMember;
  const lastSeenAdmin = seenNow.admin ?? preferences?.lastSeenReleaseAdmin;
  const seenIds = seenNow.seen ?? preferences?.seenReleaseNotes ?? [];
  const state = {
    lastSeenMember,
    lastSeenAdmin,
    seen: seenIds,
    accountCreatedAt: preferences?.accountCreatedAt,
  };
  // The admin question is asked only when an admin note could be new, or the dialog was asked for.
  const adminNoteNew =
    ready && notesSince(notes, { ...state, admin: true }).some((n) => n.audience === "admin");
  const access = useAdminAccess(adminNoteNew || byHand);
  const known = access.admin !== null || !adminNoteNew;
  const fresh = ready ? notesSince(notes, { ...state, admin: access.admin === true }) : [];

  useEffect(() => {
    if (autoOpened.current || open || !ready || !known || fresh.length === 0) return;
    if (autoOpenBlocked()) {
      const timer = setTimeout(() => setRetry((n) => n + 1), AUTO_OPEN_RETRY_MS);
      return () => clearTimeout(timer);
    }
    autoOpened.current = true;
    before.current = document.activeElement;
    setDisplay({ notes: fresh, fresh: true });
    setOpen(true);
    return undefined;
  }, [open, ready, known, fresh, retry]);

  // Opened by hand: the notes once the access is known.
  useEffect(() => {
    if (!open || !byHand || display !== null || access.admin === null) return;
    setDisplay(
      fresh.length > 0
        ? { notes: fresh, fresh: true }
        : { notes: latestNotes(notes, access.admin, RECENT_LIMIT), fresh: false },
    );
  }, [open, byHand, display, access.admin, fresh, notes]);

  const openByHand = useCallback(() => {
    before.current = document.activeElement;
    setDisplay(null);
    setByHand(true);
    setOpen(true);
  }, []);
  useEffect(() => onWhatsNewRequest(openByHand), [openByHand]);
  useBindCommands({ "whats-new": { onSelect: openByHand } });

  const markSeen = () => {
    if (!ready || display === null) return;
    const change = seenAfter(
      display.notes,
      { member: lastSeenMember, admin: lastSeenAdmin, seen: seenIds },
      notes,
      display.fresh,
    );
    if (change.member === undefined && change.admin === undefined && change.seen === undefined) {
      return;
    }
    setSeenNow((now) => ({ ...now, ...change }));
    save({
      ...(change.member === undefined ? {} : { lastSeenReleaseMember: change.member }),
      ...(change.admin === undefined ? {} : { lastSeenReleaseAdmin: change.admin }),
      ...(change.seen === undefined ? {} : { seenReleaseNotes: change.seen }),
    });
  };
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      markSeen();
      setByHand(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={chatPortalContainer()}>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" data-kaiju-portal />
        <Dialog.Content
          data-kaiju-portal
          data-kaiju-whats-new
          onOpenAutoFocus={(e) => {
            // The focus starts on Got it (review LOW), not on the first Learn more.
            e.preventDefault();
            gotIt.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            const back = before.current;
            before.current = null;
            if (back instanceof HTMLElement && back.isConnected) {
              e.preventDefault();
              back.focus();
            }
          }}
          className="bg-background text-foreground fixed top-1/2 left-1/2 z-50 grid max-h-[85vh] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-lg border p-5 shadow-lg"
        >
          <div className="grid gap-1">
            <Dialog.Title className="m-0 text-base font-semibold">
              {whatsNewTitle(buildNumberOf(build))}
            </Dialog.Title>
            <BuildLine build={build} className="m-0" />
          </div>
          <Dialog.Description className="text-muted-foreground m-0 text-sm">
            {display === null || display.fresh
              ? "What changed since you last looked."
              : "Nothing new since you last looked. The latest changes:"}
          </Dialog.Description>
          {display === null ? (
            <p className="m-0 text-sm">Loading…</p>
          ) : display.notes.length > 0 ? (
            <NoteGroups notes={display.notes} onLearnMore={() => onOpenChange(false)} />
          ) : (
            <p className="m-0 text-sm">No release notes yet.</p>
          )}
          <div className="flex justify-end">
            <Dialog.Close asChild>
              <Button type="button" ref={gotIt}>
                Got it
              </Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NoteGroups({
  notes,
  onLearnMore,
}: {
  readonly notes: readonly ReleaseNote[];
  readonly onLearnMore: () => void;
}) {
  return (
    <div className="grid gap-4">
      {groupByArea(notes).map((group) => (
        <section key={group.area} aria-label={group.area} className="grid gap-2">
          <h3 className="m-0 text-sm font-semibold">{group.area}</h3>
          <ul className="m-0 grid list-none gap-3 p-0">
            {group.notes.map((note) => {
              const Icon = ICONS[note.icon];
              return (
                <li key={note.id} className="flex gap-3" data-kaiju-release-note={note.id}>
                  <Icon aria-hidden className="text-primary mt-0.5 size-4 shrink-0" />
                  <div className="grid gap-0.5 text-sm">
                    <span className="font-medium">
                      {note.title}
                      {note.build !== undefined && (
                        <span className="text-muted-foreground font-normal">
                          {" "}
                          · build {note.build}
                        </span>
                      )}
                    </span>
                    <span className="text-muted-foreground">{note.summary}</span>
                    <span className="text-primary w-fit underline underline-offset-2">
                      <InlineLink href={note.href} onClick={onLearnMore}>
                        Learn more<span className="sr-only">: {note.title}</span>
                      </InlineLink>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
