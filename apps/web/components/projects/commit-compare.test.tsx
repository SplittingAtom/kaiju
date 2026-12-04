// @vitest-environment happy-dom
/**
 * KOBE-878 (html-iteration HI9): two commits of a project compare in the same tabs as a proposal
 * (New version, Diffs, Old version): the files that differ between them, then one file's two
 * versions. HTML renders only in the server's commit frame route (never `srcdoc`); Markdown
 * renders safely; other files get Diffs alone.
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARTIFACT_FRAME_SANDBOX } from "../../lib/chat/artifacts";
import { projectCommitFrameUrl } from "../../lib/projects/commits-api";
import { must } from "../../lib/testing/must";
import { forbidNativeConfirm, renderTeam, stubApi, TEAM } from "../admin/testing";
import { ProjectDetailPage } from "./project-detail-page";

const P = "p-1";
const enc = (s: string) => new TextEncoder().encode(s);
const project = {
  id: P,
  team_id: TEAM.id,
  slug: "budget",
  name: "Budget",
  description: "",
  instructions: "",
  default_agent_id: null,
  my_role: "reader",
  file_count: 3,
  head_commit_id: "c-3",
  live_bytes: 4096,
  history_bytes: null,
  live_objects: 3,
  history_objects: null,
  created_by: "u-bob",
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-02T10:00:00Z",
  archived_at: null,
};
const commit = (seq: number) => ({
  id: `c-${seq}`,
  project_id: P,
  seq,
  parent_id: seq > 1 ? `c-${seq - 1}` : null,
  author_user_id: "u-bob",
  author_kind: "user",
  thread_id: null,
  run_id: null,
  message: `Change ${seq}`,
  file_count: 3,
  bytes: 2048,
  created_at: "2026-11-02T10:00:00Z",
});
const entry = (path: string, sha: string) => ({
  path,
  sha256: sha.repeat(64),
  size_bytes: 20,
  mime_type: "text/plain",
  executable: false,
});
const detail = (seq: number, tree: readonly ReturnType<typeof entry>[]) =>
  [200, { commit: commit(seq), tree, diff: [] }] as const;

beforeEach(() => {
  forbidNativeConfirm();
  const settings = (window as unknown as { happyDOM?: { settings: Record<string, boolean> } })
    .happyDOM?.settings;
  if (settings) {
    settings.disableIframePageLoading = true;
    settings.handleDisabledFileLoadingAsSuccess = true;
  }
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function routes() {
  return {
    [`GET /v1/projects/${P}`]: [200, project] as const,
    [`GET /v1/projects/${P}/members`]: [200, { members: [] }] as const,
    [`GET /v1/projects/${P}/files`]: [200, { files: [] }] as const,
    [`GET /v1/threads?project_id=${P}`]: [200, { threads: [], next_cursor: null }] as const,
    "GET /v1/team/members": [200, { members: [] }] as const,
    "GET /v1/agents/runnable?limit=200": [200, { agents: [], next_cursor: null }] as const,
    [`GET /v1/projects/${P}/commits`]: [
      200,
      { commits: [commit(3), commit(2), commit(1)], next_before: null },
    ] as const,
    [`GET /v1/projects/${P}/commits/1`]: detail(1, [
      entry("site/index.html", "a"),
      entry("notes.md", "b"),
      entry("same.txt", "c"),
      entry("gone.txt", "d"),
    ]),
    [`GET /v1/projects/${P}/commits/3`]: detail(3, [
      entry("site/index.html", "e"),
      entry("notes.md", "f"),
      entry("same.txt", "c"),
      entry("data.csv", "0"),
    ]),
    [`GET /v1/projects/${P}/commits/1/files/site/index.html`]: [200, enc("<p>one</p>\n")] as const,
    [`GET /v1/projects/${P}/commits/3/files/site/index.html`]: [
      200,
      enc("<p>three</p>\n"),
    ] as const,
    [`GET /v1/projects/${P}/commits/1/files/notes.md`]: [200, enc("# Old notes\n")] as const,
    [`GET /v1/projects/${P}/commits/3/files/notes.md`]: [200, enc("# New notes\n")] as const,
    [`GET /v1/projects/${P}/commits/3/files/data.csv`]: [200, enc("a,b\n")] as const,
  };
}

async function compareOneAndThree() {
  stubApi(routes());
  renderTeam(<ProjectDetailPage projectId={P} />, { role: "member" });
  const user = userEvent.setup();
  await user.click(await screen.findByRole("tab", { name: "History" }));
  await screen.findByText("Change 3");
  const compare = screen.getByRole("button", { name: "Compare the chosen commits" });
  expect(compare.hasAttribute("disabled")).toBe(true);
  await user.click(screen.getByRole("checkbox", { name: "Choose #1 to compare" }));
  await user.click(screen.getByRole("checkbox", { name: "Choose #3 to compare" }));
  await user.click(compare);
  const files = await screen.findByRole("table", { name: "Files that differ between #1 and #3" });
  return { user, files };
}

describe("Compare two project commits (878 ac-1)", () => {
  it("lists the files that differ, and an HTML file opens in the tabs through the commit frame", async () => {
    const { user, files } = await compareOneAndThree();
    const rows = within(files)
      .getAllByRole("rowheader")
      .map((r) => r.textContent);
    expect(rows).toEqual(["data.csv", "gone.txt", "notes.md", "site/index.html"]);
    expect(within(files).getByText("Added")).toBeTruthy();
    expect(within(files).getByText("Deleted")).toBeTruthy();
    await user.click(within(files).getByRole("button", { name: "Compare site/index.html" }));
    const region = await screen.findByRole("region", {
      name: "site/index.html: #3 compared with #1",
    });
    const tabs = within(region).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["New version", "Diffs", "Old version"]);
    const shown = () => must(within(region).getByRole("tabpanel"));
    const next = must(shown().querySelector("iframe"));
    expect(next.getAttribute("src")).toBe(projectCommitFrameUrl(P, 3, "site/index.html", TEAM.id));
    expect(next.getAttribute("sandbox")).toBe(ARTIFACT_FRAME_SANDBOX);
    expect(next.hasAttribute("srcdoc")).toBe(false);
    await user.click(within(region).getByRole("tab", { name: "Old version" }));
    expect(must(shown().querySelector("iframe")).getAttribute("src")).toBe(
      projectCommitFrameUrl(P, 1, "site/index.html", TEAM.id),
    );
    await user.click(within(region).getByRole("tab", { name: "Diffs" }));
    const content = await within(region).findByLabelText(
      "Changes to site/index.html from #1 to #3",
    );
    await waitFor(() =>
      expect(must(EditorView.findFromDOM(content as HTMLElement)).state.doc.toString()).toBe(
        "<p>three</p>\n",
      ),
    );
  });

  it("Markdown renders in the tabs; an added file has no old version; other files get Diffs alone", async () => {
    const { user, files } = await compareOneAndThree();
    await user.click(within(files).getByRole("button", { name: "Compare notes.md" }));
    const md = await screen.findByRole("region", { name: "notes.md: #3 compared with #1" });
    expect(await within(md).findByRole("heading", { name: "New notes" })).toBeTruthy();
    await user.click(within(md).getByRole("tab", { name: "Old version" }));
    expect(within(md).getByRole("heading", { name: "Old notes" })).toBeTruthy();

    await user.click(within(files).getByRole("button", { name: "Compare data.csv" }));
    const csv = await screen.findByRole("region", { name: "data.csv: #3 compared with #1" });
    expect(within(csv).queryByRole("tablist")).toBeNull();
    expect(await within(csv).findByText("Not in #1.")).toBeTruthy();
  });
});
