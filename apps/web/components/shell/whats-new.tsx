"use client";

import {
  groupByArea,
  latestNotes,
  newestNoteId,
  notesSince,
  RELEASE_NOTES,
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

/**
 * Whether the caller is a Workspace or Site admin (any console they can open), asked of the
 * server only while `wanted`: null until known. Admins also see admin notes (WN-2).
 */
function useAdminAccess(wanted: boolean): boolean | null {
  const [admin, setAdmin] = useState<boolean | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (!wanted || asked.current) return;
    asked.current = true;
    Promise.all([fetchSiteAccess(), fetchTeamAccess()]).then(
      ([site, team]) =>
        setAdmin((site.ok && canOpenConsole(site.data)) || (team.ok && canOpenConsole(team.data))),
      () => setAdmin(false),
    );
  }, [wanted]);
  return admin;
}

/**
 * The What's new dialog (KOBE-1000, WN-1..3): the release notes built into the bundle
 * (`docs/release-notes`, `@kaiju/guide/whats-new`) that are new to the member since the newest
 * one they saw (`last_seen_release`), for their audience, newest first and grouped by area. It
 * opens by itself once after a build brings such notes, and from the profile menu and the palette
 * ("What's new"), where with nothing new it lists the latest notes. Got it, Esc, the overlay and
 * Learn more close it and store the newest note as seen. Nothing is stored while the preferences
 * failed to load, and a brand-new account (no `last_seen_release`) sees nothing until notes dated
 * after its creation day arrive. Rendered in the workspace only (never on sign-in or public pages).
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
  /** Seen on this page (a save does not reload the preferences). */
  const [seenNow, setSeenNow] = useState<string | null>(null);
  const autoOpened = useRef(false);
  const before = useRef<Element | null>(null);

  const ready = preferences !== null && loadFailed !== true;
  const lastSeen = seenNow ?? preferences?.lastSeenRelease;
  const state = { lastSeen, accountCreatedAt: preferences?.accountCreatedAt };
  // The admin question is asked only when an admin note could be new, or the dialog was asked for.
  const adminNoteNew =
    ready && notesSince(notes, { ...state, admin: true }).some((n) => n.audience === "admin");
  const admin = useAdminAccess(adminNoteNew || byHand);
  const known = admin !== null || !adminNoteNew;
  const fresh = ready ? notesSince(notes, { ...state, admin: admin === true }) : [];

  useEffect(() => {
    if (autoOpened.current || !ready || !known || fresh.length === 0) return;
    autoOpened.current = true;
    before.current = document.activeElement;
    setOpen(true);
  }, [ready, known, fresh.length]);

  const openByHand = useCallback(() => {
    before.current = document.activeElement;
    setByHand(true);
    setOpen(true);
  }, []);
  useEffect(() => onWhatsNewRequest(openByHand), [openByHand]);
  useBindCommands({ "whats-new": { onSelect: openByHand } });

  const markSeen = () => {
    const newest = newestNoteId(notes);
    if (newest === null || !ready) return;
    if (lastSeen !== undefined && lastSeen >= newest) return;
    setSeenNow(newest);
    save({ lastSeenRelease: newest });
  };
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      markSeen();
      setByHand(false);
    }
  };

  const shown =
    fresh.length > 0
      ? fresh
      : byHand && admin !== null
        ? latestNotes(notes, admin, RECENT_LIMIT)
        : [];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={chatPortalContainer()}>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" data-kaiju-portal />
        <Dialog.Content
          data-kaiju-portal
          data-kaiju-whats-new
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
            {fresh.length > 0
              ? "What changed since you last looked."
              : "Nothing new since you last looked. The latest changes:"}
          </Dialog.Description>
          {shown.length > 0 ? (
            <NoteGroups notes={shown} onLearnMore={() => onOpenChange(false)} />
          ) : (
            <p className="m-0 text-sm">{admin === null ? "Loading…" : "No release notes yet."}</p>
          )}
          <div className="flex justify-end">
            <Dialog.Close asChild>
              <Button type="button">Got it</Button>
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
