"use client";

import { useState } from "react";
import { isUuid } from "../../lib/memory/ids";
import type { MemoryTarget } from "../../lib/memory/api";
import { isReviewLink, memoryTabOf, showTabInUrl, type MemoryTab } from "../../lib/memory/tabs";
import { useTeamAccess } from "../admin/console-context";
import { MemoryPanel } from "../memory/memory-panel";
import { MyMemories } from "../memory/my-memories";
import { MyProposals } from "../memory/proposals/my-proposals";
import { MySiteProposals } from "../memory/site-proposals/my-site-proposals";
import { MyMemoryQuality } from "../memory/quality/my-memory-quality";
import { AgentSuggestionSetting } from "../memory/agent-suggestion-setting";
import { ReviewSection } from "../memory/review/review-section";
import { Workbench } from "../memory/workbench/workbench";
import { takePrompt } from "../../lib/memory/workbench-api";
import { SuggestionsReview } from "../memory/suggestions/suggestions-review";
import { lastThreadId } from "../../lib/shell/last-thread";
import { ProjectPicker } from "../projects/project-picker";
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/console";

/** `?project=<uuid>` opens that project's memory instead of the person's own. */
function projectFromLocation(): string | null {
  const project = new URLSearchParams(window.location.search).get("project");
  return project !== null && isUuid(project) ? project : null;
}

/** Keeps the address in step with the picker, so a link or a refresh reopens the same memory. */
function showInUrl(projectId: string | null): void {
  const url = new URL(window.location.href);
  if (projectId === null) url.searchParams.delete("project");
  else url.searchParams.set("project", projectId);
  window.history.replaceState(null, "", url);
}

/**
 * `?run=<uuid>` (an answer's "Why these memories?", MW-9): its run and the prompt it handed over;
 * `prompt` null when the text didn't arrive (a reload, storage off).
 */
function startFromLocation():
  { readonly prompt: string | null; readonly sourceRunId: string } | undefined {
  const run = new URLSearchParams(window.location.search).get("run");
  if (run === null || !isUuid(run)) return undefined;
  const id = run.toLowerCase();
  return { prompt: takePrompt(id), sourceRunId: id };
}

/** The explainer line under each tab (KOBE-1058, MN-7). */
const MEMORIES_ABOUT =
  "Short facts you or the agent saved. Kaiju uses them to personalise its answers.";
const NOTES_ABOUT =
  "Longer note files the agent writes, such as MEMORY.md and topics/. They also show in the Agent Notes section of the Workspace Rail.";

/**
 * The one Memory page (`/me/memory`, the bar's My memory; KOBE-384, SM5): **Memories** (default,
 * the Me editor) and **Notes** (the memory files of KOBE-158, unchanged, with the project picker
 * of KOBE-164) and **Workbench** (KOBE-958: which memories an agent would get for a prompt, the
 * member's own full view in the active Workspace). `?tab=notes` or `?project=` opens Notes;
 * `?tab=workbench&run=<id>` the Workbench started from that message. The page's one label is My
 * memory; the tabs name its parts (no second title, KOBE-384 review M5).
 */
export function MyMemoryPage() {
  const access = useTeamAccess();
  const teamId = access.team.id;
  const [tab, setTab] = useState<MemoryTab>(() => memoryTabOf(window.location.search));
  // `?review=1`: opened for a finished learning pass (KOBE-396); To review takes focus.
  // `?tab=review` (KOBE-395's Review N candidates and /learn) does the same.
  const [forReview] = useState(() => isReviewLink(window.location.search));
  // `?thread=<uuid>`: the bell's Open To review names its conversation; else the one on screen.
  const [reviewThread] = useState(() => {
    const id = new URLSearchParams(window.location.search).get("thread");
    return id !== null && isUuid(id) ? id.toLowerCase() : lastThreadId(teamId);
  });
  // `?proposal=<uuid>`: the bell's outcome of a Workspace proposal (KOBE-397).
  const [proposal] = useState(() => {
    const id = new URLSearchParams(window.location.search).get("proposal");
    return id !== null && isUuid(id) ? id.toLowerCase() : null;
  });
  // `?site_proposal=<uuid>`: the bell's notice about one of your Site proposals (KOBE-404).
  const [siteProposal] = useState(() => {
    const id = new URLSearchParams(window.location.search).get("site_proposal");
    return id !== null && isUuid(id) ? id.toLowerCase() : null;
  });
  const [projectId, setProjectId] = useState(projectFromLocation);
  const [start] = useState(startFromLocation);
  const target: MemoryTarget =
    projectId === null ? { scope: "user" } : { scope: "project", projectId };
  return (
    <>
      <PageHeader title="My memory" />
      <Tabs
        value={tab}
        onValueChange={(value) => {
          const next: MemoryTab = value === "notes" || value === "workbench" ? value : "memories";
          showTabInUrl(next);
          if (next === "notes") showInUrl(projectId);
          setTab(next);
        }}
      >
        <TabsList label="Memory">
          <TabsTrigger value="memories">Memories</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
          <TabsTrigger value="workbench">Workbench</TabsTrigger>
        </TabsList>
        {/* Kept mounted while Notes is shown, so an unsent memory and the Undo bar survive. */}
        <TabsContent
          value="memories"
          forceMount
          hidden={tab !== "memories"}
          aria-describedby="memory-tab-memories-about"
        >
          <p id="memory-tab-memories-about" className="m-0 mb-3 text-sm text-console-muted">
            {MEMORIES_ABOUT}
          </p>
          <ReviewSection teamId={teamId} threadId={reviewThread} autoFocus={forReview} />
          <MyProposals teamId={teamId} focusId={proposal} />
          <MySiteProposals teamId={teamId} focusId={siteProposal} />
          {/* Readers' suggestions for the notes of projects the person decides (KOBE-652). */}
          <SuggestionsReview teamId={teamId} />
          <MyMemories teamId={teamId} />
          <MyMemoryQuality teamId={teamId} />
          {/* KOBE-1036: the agent suggestion switch (Agent builder 5.13). */}
          <AgentSuggestionSetting teamId={teamId} />
        </TabsContent>
        <TabsContent value="notes" aria-describedby="memory-tab-notes-about">
          <p id="memory-tab-notes-about" className="m-0 mb-3 text-sm text-console-muted">
            {NOTES_ABOUT}
          </p>
          <ProjectPicker
            value={projectId}
            onChange={(id) => {
              showInUrl(id);
              setProjectId(id);
            }}
          />
          <MemoryPanel key={projectId ?? "me"} teamId={teamId} target={target} />
        </TabsContent>
        <TabsContent value="workbench">
          <Workbench
            level="me"
            teamId={teamId}
            rights={{
              own: true,
              team: access.permissions.includes("team.memory.curate"),
              site: false,
              policy: false,
            }}
            {...(start ? { initial: start } : {})}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}
