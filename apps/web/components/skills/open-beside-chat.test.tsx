// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onOpenSkillRequest } from "../../lib/skills/skill-tabs";
import { forbidNativeConfirm, renderTeam, stubApi } from "../admin/testing";
import { PanelCloseContext } from "../shell/panel-close";
import { SkillList } from "./skill-list";
import { WorkbenchList } from "./workbench-list";

/**
 * KOBE-963 (spec §6.3, SB-D3): on the Skills pages over the chat, "Open beside chat" opens a
 * draft's builder in the conversation on screen and closes the panel; "Edit beside chat" on a
 * published skill makes a draft of its latest version first. Outside the panel neither shows.
 */
const D1 = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const D2 = "5d1c2b3a-4f5e-4d6c-8b7a-9f8e7d6c5b4a";
const BUILDER = {
  role: "contributor",
  permissions: ["team.personal.create", "team.skills.publish"],
} as const;
const DRAFT = (id: string, name: string) => ({
  id,
  name,
  shared: false,
  mine: true,
  owner_user_id: "u-me",
  started_from: "blank",
  parent_ref: null,
  from_conversation: false,
  co_edited: false,
  rev: 1,
  size_bytes: 10,
  file_count: 1,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
  updated_by: "u-me",
});
const SKILL = {
  id: "s-1",
  scope: "personal",
  slug: "my-notes",
  description: "notes",
  latest_version: 2,
  latest_semver: "1.1.0",
  owner_user_id: "u-me",
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
};

let opened: string[];
let stop: () => void;
beforeEach(() => {
  forbidNativeConfirm();
  opened = [];
  stop = onOpenSkillRequest((id) => opened.push(id));
});
afterEach(() => {
  stop();
  cleanup();
  vi.unstubAllGlobals();
});

function inPanel(ui: ReactElement) {
  const close = vi.fn();
  renderTeam(<PanelCloseContext.Provider value={close}>{ui}</PanelCloseContext.Provider>, BUILDER);
  return close;
}

describe("Open beside chat (Workbench list)", () => {
  it("opens the draft's builder beside the chat and closes the panel", async () => {
    stubApi({
      "GET /v1/skills/drafts": [200, { drafts: [DRAFT(D1, "weekly-report")], next: null }],
    });
    const close = inPanel(<WorkbenchList />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Open weekly-report beside the chat" }),
    );
    expect(opened).toEqual([D1]);
    expect(close).toHaveBeenCalled();
  });

  it("is not offered outside the panel over the chat", async () => {
    stubApi({
      "GET /v1/skills/drafts": [200, { drafts: [DRAFT(D1, "weekly-report")], next: null }],
    });
    renderTeam(<WorkbenchList />, BUILDER);
    await screen.findByRole("link", { name: "weekly-report" });
    expect(screen.queryByRole("button", { name: /beside the chat/ })).toBeNull();
  });
});

describe("Edit beside chat (published skills, SB-D3)", () => {
  it("makes a draft of the latest version and opens its builder beside the chat", async () => {
    const calls = stubApi({
      "GET /v1/skills?scope=personal": [200, { skills: [SKILL] }],
      "POST /v1/skills/drafts/fork": [201, { draft: DRAFT(D2, "my-notes") }],
    });
    const close = inPanel(<SkillList scope="personal" />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit my-notes beside the chat" }),
    );
    await waitFor(() => expect(opened).toEqual([D2]));
    expect(close).toHaveBeenCalled();
    const fork = calls.find((c) => c.method === "POST");
    expect(JSON.parse(fork?.body as string)).toEqual({
      source: { kind: "personal", skillId: "s-1" },
    });
  });
});
