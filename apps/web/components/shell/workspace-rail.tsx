"use client";

import { ThreadListPrimitive, useAuiState } from "@assistant-ui/react";
import { useEffect, useRef, type ComponentProps } from "react";
import type { ApiError } from "../../lib/api/client";
import type { FilesApi } from "../../lib/files/api";
import { ErrorNotice } from "../admin/error-notice";
import { useEndDraftProject } from "../chat/use-draft-project";
import { useMyTeams, type MyTeamsState } from "../../app/team-switcher";
import { useOpenConsoles } from "../admin/console-links";
import { THREADS_PANEL_HREF } from "../../lib/shell/panels";
import { isAppSection, type FixedSectionId } from "../../lib/shell/workspace-rail-sections";
import { IconAction } from "./icon-action";
import { AppIconGlyph } from "../apps/app-icon";
import { useOpenPanel } from "./panel-close";
import { OVERALL_LABEL, useOverallActivity } from "../chat/thread-activity";
import { RailDropOverlay, useRailDropZone } from "./rail-drop-zone";
import { railDocked } from "../../lib/shell/layout";
import { RAIL_ID, RailResizeHandle } from "./rail-resize";
import { useRail, type RailApi } from "./rail-state";
import { useShellBand } from "./shell-band";
import { useModalLayer } from "./use-modal-layer";
import { RailTeam, RailTeamIcon } from "./rail-team";
import { useBoundCommands } from "./command-bindings";
import { useFocusedPane } from "../chat/pane-context";
import { RailAccordion } from "./workspace-rail-sections";
import { useWorkspaceRailSections, type WorkspaceRailSections } from "./workspace-rail-content";
import styles from "./workspace-rail.module.css";
import { RAIL_ACTION, RAIL_ACTION_VARIANT, RAIL_HEADER_VARIANT } from "./rail-action";

/** The id of the accordion the top line's collapse and the strip's expand control. */
export const RAIL_SECTIONS_ID = "kaiju-rail-sections";

/** The drawer closes once a thread is on screen, however it was opened (CE8). */
function useFoldOnThreadChange({ closeDrawer }: RailApi) {
  const threadId = useAuiState((s) => s.threadListItem.id);
  const seen = useRef(threadId);
  useEffect(() => {
    if (seen.current === threadId) return;
    seen.current = threadId;
    closeDrawer();
  }, [threadId, closeDrawer]);
}

const STRIP_COMMANDS: Readonly<
  Record<FixedSectionId, "show-projects" | "show-shared-folders" | "show-files" | "show-memory">
> = {
  projects: "show-projects",
  "shared-folders": "show-shared-folders",
  "my-files": "show-files",
  memory: "show-memory",
};

/**
 * The collapsed strip's section icons (KOBE-1129, WR-8): one per section on screen (Projects,
 * Shared Folders, My Files, Memory, each app with its own icon, KOBE-1134); each expands the Workspace Rail with that section open and focused
 * (saved like the rail's own toggle).
 */
function StripSections({
  rail,
  sections,
}: {
  readonly rail: RailApi;
  readonly sections: WorkspaceRailSections;
}) {
  return (
    <div className={styles.stripSections} data-kaiju-strip-sections>
      {sections.list
        .filter((section) => section.hidden !== true)
        .map((section) =>
          isAppSection(section.id) ? (
            <IconAction
              key={section.id}
              command="show-apps"
              label={`Show ${section.title}`}
              side="right"
              variant={RAIL_ACTION_VARIANT}
              className={RAIL_ACTION}
              data-kaiju-strip-section={section.id}
              onClick={() => rail.reveal(section.id, { toggle: true })}
            >
              <AppIconGlyph icon={section.appIcon ?? null} />
            </IconAction>
          ) : (
            <IconAction
              key={section.id}
              command={STRIP_COMMANDS[section.id as FixedSectionId]}
              side="right"
              variant={RAIL_ACTION_VARIANT}
              className={RAIL_ACTION}
              data-kaiju-strip-section={section.id}
              onClick={() => rail.reveal(section.id, { toggle: true })}
            />
          ),
        )}
    </div>
  );
}

/**
 * The icons of the collapsed Workspace Rail (CE5): Expand the Workspace Rail at the top (saved like
 * Mod+B), the Workspace's initials (name and role as the tooltip, WR-5), New conversation,
 * Threads (the panel, KOBE-453), Team console for those who may open it (KOBE-914), then one icon
 * per section (WR-8). Hidden, not unmounted, while the rail is expanded, so focus can return to
 * the icon that opened a drawer.
 */
function CollapsedIcons({
  rail,
  teams,
  teamName,
  teamConsole,
  sections,
}: {
  readonly rail: RailApi;
  readonly teams: MyTeamsState;
  readonly teamName: string;
  /** The member may open Team console (the server's answer, `useOpenConsoles`). */
  readonly teamConsole: boolean;
  readonly sections: WorkspaceRailSections;
}) {
  const endDraftProject = useEndDraftProject();
  return (
    <div className={styles.icons} hidden={!rail.collapsed}>
      <IconAction
        command="expand-rail"
        side="right"
        variant={RAIL_ACTION_VARIANT}
        className={RAIL_ACTION}
        aria-expanded={false}
        aria-controls={RAIL_SECTIONS_ID}
        onClick={() => rail.toggle(false)}
      />
      <RailTeamIcon teams={teams} teamName={teamName} />
      <NewConversation
        onClick={endDraftProject}
        side="right"
        variant={RAIL_ACTION_VARIANT}
        className={RAIL_ACTION}
      />
      <ThreadsButton command="show-threads" side="right" className={RAIL_ACTION} />
      {teamConsole && (
        <IconAction
          command="team-console"
          side="right"
          variant={RAIL_ACTION_VARIANT}
          className={RAIL_ACTION}
        />
      )}
      <StripSections rail={rail} sections={sections} />
    </div>
  );
}

/**
 * Opens the Threads panel over the workspace (KOBE-453). With the rows out of the rail, it carries
 * their activity: a dot while any conversation runs or waits for the member's approval.
 */
function ThreadsButton({
  command,
  size,
  side,
  className,
  variant = RAIL_ACTION_VARIANT,
}: {
  readonly command: "rail-threads" | "show-threads";
  readonly size?: "sm";
  readonly side: "bottom" | "right";
  readonly className: string;
  readonly variant?: typeof RAIL_ACTION_VARIANT | typeof RAIL_HEADER_VARIANT;
}) {
  const openPanel = useOpenPanel();
  const activity = useOverallActivity();
  return (
    <IconAction
      command={command}
      badge={activity === "idle" ? undefined : OVERALL_LABEL[activity]}
      data-kaiju-activity={activity}
      size={size}
      side={side}
      variant={variant}
      className={className}
      aria-haspopup="dialog"
      onClick={() => openPanel?.(THREADS_PANEL_HREF)}
    />
  );
}

/**
 * New conversation, then Threads, which opens the Threads panel over the workspace (KOBE-453):
 * New sits immediately left of it.
 */
function ThreadActions() {
  const endDraftProject = useEndDraftProject();
  return (
    <>
      <NewConversation
        onClick={endDraftProject}
        size="sm"
        side="bottom"
        variant={RAIL_HEADER_VARIANT}
        className={`size-7 ${RAIL_ACTION}`}
      />
      <ThreadsButton
        command="rail-threads"
        size="sm"
        side="bottom"
        variant={RAIL_HEADER_VARIANT}
        className={`size-7 ${RAIL_ACTION}`}
      />
    </>
  );
}

/** Team console, for the members the server lets in (team admins; KOBE-419: from the bar). */
function TeamConsoleLink({ shown }: { readonly shown: boolean }) {
  if (!shown) return null;
  return (
    <IconAction
      command="team-console"
      size="sm"
      side="bottom"
      variant={RAIL_HEADER_VARIANT}
      className={`size-7 ${RAIL_ACTION}`}
    />
  );
}

/**
 * The Workspace Rail's top line (KOBE-419, KOBE-453; WR-6): the Workspace switcher with the role
 * icon (WR-5), New conversation, Threads (the panel), Team console for team admins, then Collapse
 * the Workspace Rail. The Files panel toggle went with the accordion (KOBE-1129): each section
 * shows or hides its own content. The name truncates; the buttons never shrink or wrap.
 */
function RailHeader({
  rail,
  teams,
  teamName,
  teamConsole,
}: {
  readonly rail: RailApi;
  readonly teams: MyTeamsState;
  readonly teamName: string;
  readonly teamConsole: boolean;
}) {
  return (
    <>
      <div className={styles.header} data-rail-header>
        <RailTeam teams={teams} teamName={teamName} />
        <div className={styles.headerActions}>
          <ThreadActions />
          <TeamConsoleLink shown={teamConsole} />
          <IconAction
            command="toggle-rail"
            label={rail.drawer ? "Close the Workspace Rail" : undefined}
            side="right"
            size="sm"
            variant={RAIL_HEADER_VARIANT}
            className={`size-7 ${RAIL_ACTION}`}
            aria-expanded
            aria-controls={RAIL_SECTIONS_ID}
            onClick={() => rail.toggle(true)}
          />
        </div>
      </div>
      {teams.error !== null && (
        <p role="alert" className={styles.teamError}>
          {teams.error}
        </p>
      )}
    </>
  );
}

/**
 * New conversation (SC-7): replaces the focused pane's conversation. With a second pane focused
 * (split conversations, SC-A) it runs that pane's binding; otherwise the first pane's thread list
 * starts one, as before.
 */
function NewConversation(props: Omit<ComponentProps<typeof IconAction>, "command">) {
  const focused = useFocusedPane();
  const bound = useBoundCommands()["new-thread"]?.onSelect;
  if (focused === "secondary" && bound !== undefined) {
    return <IconAction {...props} command="new-thread" onClick={bound} />;
  }
  return (
    <ThreadListPrimitive.New asChild>
      <IconAction {...props} command="new-thread" />
    </ThreadListPrimitive.New>
  );
}

/**
 * The Workspace Rail (CE2, CE5, KOBE-198; KOBE-1129): its top line (WR-6), then the accordion of
 * its sections (WR-1..WR-4, `workspace-rail-content.tsx`): Projects, My Files, Memory, then one
 * section per app a Site admin placed in the rail. Several sections may be open at once (one on a
 * phone, WR-10); which, and their heights, are remembered per member per Workspace on the server.
 * The threads are a panel over the workspace since KOBE-453 (`threads-panel.tsx`). 280 px, or
 * 48 px collapsed to the Workspace's initials and icons, one per section (WR-8). The sections
 * stay mounted (hidden) while collapsed, so their state survives; collapsed, nothing wakes and
 * no app runs. The whole rail is the drop zone for files (A3, KOBE-199, `rail-drop-zone.tsx`).
 *
 * Below 1100 px an expanded rail is a modal drawer (CE7, CE8, KOBE-201): focus moves in, the rest
 * of the chat is inert, Escape or a press outside closes it and focus returns to the control that
 * opened it. Under 768 px the collapsed rail is not shown at all; the bar opens the drawer.
 *
 * On wide windows the expanded rail has a drag handle on its right edge (KOBE-305,
 * `rail-resize.tsx`), beside the aside so it is laid out against the grid, not the rail's scroll.
 */
export function WorkspaceRail({
  teamName,
  listError,
  filesApi,
}: {
  readonly teamName: string;
  /** A thread could not be read (the list, or the one opened): said here and in the Threads panel. */
  readonly listError: ApiError | null;
  readonly filesApi: FilesApi;
}) {
  const rail = useRail();
  if (!rail) throw new Error("WorkspaceRail needs a RailProvider");
  useFoldOnThreadChange(rail);
  const aside = useRef<HTMLElement>(null);
  const { collapsed, drawer } = rail;
  useModalLayer(aside, drawer, rail.closeDrawer, { modal: true, escape: true });
  const band = useShellBand();
  const single = band === "single";
  const resizable = railDocked(band) && !collapsed && !drawer;
  const drop = useRailDropZone(filesApi, rail);
  // One read of the member's teams for the top line and the collapsed strip.
  const teams = useMyTeams(false);
  // One read of the consoles the member may open, for the top line and the strip (KOBE-914).
  const teamConsole = useOpenConsoles().includes("team");
  const sections = useWorkspaceRailSections({
    rail,
    filesApi,
    teams,
    teamName,
    drop,
    single,
  });

  return (
    <>
      <aside
        ref={aside}
        id={RAIL_ID}
        aria-label="Workspace Rail"
        className={styles.rail}
        {...(collapsed ? { "data-collapsed": "" } : {})}
        {...(rail.pickerShown ? { "data-picker": "" } : {})}
        // The member's stored layout (collapsed, width, sections) is applied (KOBE-415).
        {...(rail.settled && sections.loaded ? { "data-settled": "" } : {})}
        {...(drawer ? { "data-drawer": "", role: "dialog", "aria-modal": true, tabIndex: -1 } : {})}
        {...drop.handlers}
      >
        {drop.active && <RailDropOverlay />}
        {!single && (
          <CollapsedIcons
            rail={rail}
            teams={teams}
            teamName={teamName}
            teamConsole={teamConsole}
            sections={sections}
          />
        )}
        <div className={styles.expanded} hidden={collapsed}>
          <RailHeader rail={rail} teams={teams} teamName={teamName} teamConsole={teamConsole} />
          {listError && (
            <div className={styles.listError}>
              <ErrorNotice error={listError} />
            </div>
          )}
          <div
            id={RAIL_SECTIONS_ID}
            role="group"
            aria-label="Workspace Rail sections"
            className={styles.sections}
          >
            {sections.notices}
            <RailAccordion
              sections={sections.list}
              layout={sections.layout}
              single={single}
              onToggle={sections.toggle}
              onResize={sections.resize}
            />
            {sections.footer}
          </div>
        </div>
      </aside>
      {resizable && (
        <RailResizeHandle
          width={rail.shownWidth}
          onChange={rail.setWidth}
          onReset={rail.resetWidth}
        />
      )}
    </>
  );
}
