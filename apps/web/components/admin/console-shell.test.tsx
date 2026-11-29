// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult } from "../../lib/api/client";
import type { ConsoleAccess, SiteAccess, TeamAccess } from "../../lib/admin/nav/types";
import { ACTIVE_TEAM_EVENT } from "../../lib/teams";
import { WORKSPACE_STATE_EVENT } from "../../lib/workspace-deletion";
import { must } from "../../lib/testing/must";
import { ConsoleShell } from "./console-shell";
import { ISOLATION_EVENT } from "./isolation-banner";
import { forbidNativeConfirm } from "./testing";

beforeEach(forbidNativeConfirm);

const user = { id: "u-1", name: "Ada", email: "a@x.io" };
const ok = <T,>(data: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, status: 200, data });
const fail = (status: number, code: string, message: string): Promise<ApiResult<ConsoleAccess>> =>
  Promise.resolve({ ok: false, error: { status, code, message } });
const site = (siteRole: SiteAccess["siteRole"]) => () =>
  ok<ConsoleAccess>({ console: "site", user, siteRole });
const TEAM_ADMIN = [
  "team.members.manage",
  "team.agents.build",
  "team.agents.suspend",
  "team.models.manage",
  "team.budgets.manage",
  "team.connectors.manage",
  "team.egress.manage",
  "team.policy.manage",
  "team.skills.review",
  "team.retention.manage",
  "team.eval.manage",
  "team.audit.read",
];
const team = (role: TeamAccess["role"], permissions: string[]) => () =>
  ok<ConsoleAccess>({
    console: "team",
    user,
    team: { id: "t-1", slug: "fin", name: "Finance" },
    role,
    permissions,
  });

function stubFetch(isolation: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body =
        url === "/v1/me/teams"
          ? {
              activeTeamId: "t-1",
              teams: [{ id: "t-1", slug: "fin", name: "Finance", role: "team_admin" }],
            }
          : isolation;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

const pageMounted = vi.fn();
function Page() {
  pageMounted();
  return <h1>The page</h1>;
}

beforeEach(() => {
  pageMounted.mockClear();
  // The site shell's isolation banner asks for the status (verified unless a test says
  // otherwise); the team console's switcher asks for the caller's teams.
  stubFetch({ state: "verified", agentsEnabled: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("site console", () => {
  it.each(["owner", "admin"] as const)("opens for the %s with grouped navigation", async (role) => {
    render(
      <ConsoleShell kind="site" pathname="/admin/site/users" loadAccess={site(role)}>
        <Page />
      </ConsoleShell>,
    );
    expect(await screen.findByRole("heading", { name: "The page" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Site console sections" });
    const current = within(nav).getByRole("link", { name: "Users" });
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.getAttribute("href")).toBe("/admin/site/users");
    expect(within(nav).queryByRole("link", { name: /Web search/ })).toBeNull(); // KOBE-606
    expect(within(nav).getByRole("list", { name: "People" })).toBeTruthy();
  });

  it("offers the theme toggle in the header, as the chat bar does (KOBE-282)", async () => {
    render(
      <ConsoleShell kind="site" pathname="/admin/site/users" loadAccess={site("owner")}>
        <Page />
      </ConsoleShell>,
    );
    const header = await screen.findByRole("banner");
    expect(within(header).getByRole("button", { name: "Dark theme" })).toBeTruthy();
  });

  it("refuses a plain user and never mounts the page", async () => {
    render(
      <ConsoleShell kind="site" pathname="/admin/site/users" loadAccess={site("user")}>
        <Page />
      </ConsoleShell>,
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /You don.t have access to the Site console\. Ask your site Owner or an Admin\./,
    );
    expect(screen.queryByRole("navigation", { name: /sections/ })).toBeNull();
    expect(pageMounted).not.toHaveBeenCalled();
  });

  it("shows checking state, then a sign-in link when the session is gone", async () => {
    render(
      <ConsoleShell
        kind="site"
        pathname="/admin/site"
        loadAccess={() => fail(401, "unauthenticated", "Sign in to continue.")}
      >
        <Page />
      </ConsoleShell>,
    );
    expect(screen.getByRole("status").textContent).toMatch(/Checking your access/);
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(pageMounted).not.toHaveBeenCalled();
  });

  it("shows the isolation banner while agents are disabled", async () => {
    stubFetch({
      state: "missing",
      agentsEnabled: false,
      message: "x",
      checkedAt: "",
      docs: "",
    });
    render(
      <ConsoleShell kind="site" pathname="/admin/site/users" loadAccess={site("admin")}>
        <Page />
      </ConsoleShell>,
    );
    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toMatch(/isolation runtime is missing/);
    expect(within(banner).getByRole("link").getAttribute("href")).toBe("/admin/site/isolation");
  });
});

describe("team console", () => {
  it("opens for a team admin and names the team", async () => {
    render(
      <ConsoleShell
        kind="team"
        pathname="/admin/team/members"
        loadAccess={team("team_admin", TEAM_ADMIN)}
      >
        <Page />
      </ConsoleShell>,
    );
    expect(await screen.findByRole("heading", { name: "The page" })).toBeTruthy();
    // The switcher names the team and role; the header names the person.
    expect((await screen.findByRole("navigation", { name: "Workspace" })).textContent).toMatch(
      /Finance/,
    );
    expect(
      screen.getByRole("link", { name: "Members and roles" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it.each([["member", ["team.read", "team.members.read", "team.agents.use"]]] as const)(
    "refuses a %s",
    async (role, permissions) => {
      render(
        <ConsoleShell kind="team" pathname="/admin/team" loadAccess={team(role, [...permissions])}>
          <Page />
        </ConsoleShell>,
      );
      expect((await screen.findByRole("alert")).textContent).toMatch(/team admins/);
      expect(pageMounted).not.toHaveBeenCalled();
    },
  );

  it("shows team admins the deletion banner with no actions (KOBE-791)", async () => {
    const pending = () =>
      ok<ConsoleAccess>({
        console: "team",
        user,
        team: {
          id: "t-1",
          slug: "fin",
          name: "Finance",
          state: "pending_deletion",
          deleteAfter: "2026-12-29T10:00:00.000Z",
        },
        role: "team_admin",
        permissions: TEAM_ADMIN,
      });
    render(
      <ConsoleShell kind="team" pathname="/admin/team/members" loadAccess={pending}>
        <Page />
      </ConsoleShell>,
    );
    expect(await screen.findByRole("heading", { name: "The page" })).toBeTruthy();
    const banner = screen.getByText("This workspace is scheduled for deletion").closest("div");
    expect(banner?.parentElement?.textContent).toMatch(/Only a site admin can cancel/);
    expect(banner?.parentElement?.querySelector("button")).toBeNull();
  });

  it("shows the banner without remounting the page after a 409 workspace_pending_deletion (review L3)", async () => {
    let pending = false;
    const load = () =>
      ok<ConsoleAccess>({
        console: "team",
        user,
        team: {
          id: "t-1",
          slug: "fin",
          name: "Finance",
          state: pending ? "pending_deletion" : "active",
          deleteAfter: pending ? "2026-12-29T10:00:00.000Z" : null,
        },
        role: "team_admin",
        permissions: TEAM_ADMIN,
      });
    const mounts = vi.fn();
    function Mounted() {
      useEffect(() => mounts(), []);
      return <h1>The page</h1>;
    }
    render(
      <ConsoleShell kind="team" pathname="/admin/team/members" loadAccess={load}>
        <Mounted />
      </ConsoleShell>,
    );
    expect(await screen.findByRole("heading", { name: "The page" })).toBeTruthy();
    expect(screen.queryByText("This workspace is scheduled for deletion")).toBeNull();
    pending = true;
    act(() => {
      window.dispatchEvent(new Event(WORKSPACE_STATE_EVENT));
    });
    expect(await screen.findByText("This workspace is scheduled for deletion")).toBeTruthy();
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it("shows no deletion banner in an active workspace", async () => {
    render(
      <ConsoleShell
        kind="team"
        pathname="/admin/team/members"
        loadAccess={team("team_admin", TEAM_ADMIN)}
      >
        <Page />
      </ConsoleShell>,
    );
    expect(await screen.findByRole("heading", { name: "The page" })).toBeTruthy();
    expect(screen.queryByText("This workspace is scheduled for deletion")).toBeNull();
  });

  it("opens for a builder, who gets the agent builder only", async () => {
    render(
      <ConsoleShell
        kind="team"
        pathname="/admin/team/agents"
        loadAccess={team("contributor", ["team.read", "team.agents.use", "team.agents.build"])}
      >
        <Page />
      </ConsoleShell>,
    );
    const nav = await screen.findByRole("navigation");
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Team agents"]);
    expect(pageMounted).toHaveBeenCalled();
  });

  it("asks to choose a team when none is active", async () => {
    render(
      <ConsoleShell
        kind="team"
        pathname="/admin/team"
        loadAccess={() => fail(409, "no_active_team", "Choose a team first.")}
      >
        <Page />
      </ConsoleShell>,
    );
    expect(await screen.findByRole("link", { name: "Choose a workspace" })).toBeTruthy();
  });

  it("does not mount a section the role doesn't cover", async () => {
    render(
      <ConsoleShell
        kind="team"
        pathname="/admin/team/budgets"
        loadAccess={team("team_admin", ["team.members.manage"])}
      >
        <Page />
      </ConsoleShell>,
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(/doesn't include this section/);
    expect(pageMounted).not.toHaveBeenCalled();
    // …and only the permitted sections are offered.
    const nav = screen.getByRole("navigation", { name: "Team console sections" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Members and roles", "Invitations"]);
  });
});

describe("navigation on narrow screens", () => {
  it("folds the section list behind a labelled toggle", async () => {
    const { container } = render(
      <ConsoleShell kind="site" pathname="/admin/site/users" loadAccess={site("admin")}>
        <Page />
      </ConsoleShell>,
    );
    const toggle = await screen.findByRole("button", { name: "Section: Users" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const list = container.querySelector(`#${toggle.getAttribute("aria-controls") ?? "missing"}`);
    expect(list).not.toBeNull();
    toggle.click();
    expect(
      (await screen.findByRole("button", { name: "Section: Users" })).getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

describe("fresh session without an active team", () => {
  it("offers the switcher and checks again once a team is active", async () => {
    let calls = 0;
    const load = () => {
      calls += 1;
      return calls === 1
        ? fail(409, "no_active_team", "Choose a team first.")
        : team("team_admin", TEAM_ADMIN)();
    };
    render(
      <ConsoleShell kind="team" pathname="/admin/team" loadAccess={load}>
        <Page />
      </ConsoleShell>,
    );
    expect(await screen.findByRole("link", { name: "Choose a workspace" })).toBeTruthy();
    window.dispatchEvent(new Event(ACTIVE_TEAM_EVENT));
    expect(await screen.findByRole("heading", { name: "The page" })).toBeTruthy();
    expect(calls).toBe(2);
  });
});

describe("isolation banner", () => {
  it("clears when the Isolation page re-checks successfully", async () => {
    stubFetch({ state: "missing", agentsEnabled: false, message: "x", checkedAt: "", docs: "" });
    render(
      <ConsoleShell kind="site" pathname="/admin/site/users" loadAccess={site("admin")}>
        <Page />
      </ConsoleShell>,
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(/isolation runtime is missing/);
    window.dispatchEvent(new CustomEvent(ISOLATION_EVENT, { detail: "verified" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("re-checking access", () => {
  it("shows the checking state again while it asks after kaiju:active-team", async () => {
    // Every answer here is a promise the test controls, so it flushes them with act() instead of
    // polling for the DOM against testing-library's 1 s deadline (which a loaded runner can miss).
    let release: (v: ApiResult<ConsoleAccess>) => void = () => undefined;
    let calls = 0;
    const load = () => {
      calls += 1;
      if (calls === 1) return team("team_admin", TEAM_ADMIN)();
      return new Promise<ApiResult<ConsoleAccess>>((resolve) => {
        release = resolve;
      });
    };
    render(
      <ConsoleShell kind="team" pathname="/admin/team" loadAccess={load}>
        <Page />
      </ConsoleShell>,
    );
    await act(async () => undefined); // the first answer is already resolved
    expect(screen.getByRole("heading", { name: "The page" })).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event(ACTIVE_TEAM_EVENT));
    });
    // The event's state change is synchronous: the old answer is gone before the new one arrives.
    expect(calls).toBe(2);
    expect(screen.getByText("Checking your access…").getAttribute("role")).toBe("status");
    expect(screen.queryByRole("heading", { name: "The page" })).toBeNull();
    await act(async () => {
      release({
        ok: true,
        status: 200,
        data: {
          console: "team",
          user,
          team: { id: "t-2", slug: "ops", name: "Ops" },
          role: "team_admin",
          permissions: TEAM_ADMIN,
        },
      });
    });
    expect(screen.getByRole("heading", { name: "The page" })).toBeTruthy();
  });

  it("never keeps a page's state across teams: pages remount per team", async () => {
    let calls = 0;
    const teams = [
      { id: "t-1", slug: "fin", name: "Finance" },
      { id: "t-2", slug: "ops", name: "Ops" },
    ];
    const load = () =>
      ok<ConsoleAccess>({
        console: "team",
        user,
        team: must(teams[Math.min(calls++, 1)]),
        role: "team_admin",
        permissions: TEAM_ADMIN,
      });
    render(
      <ConsoleShell kind="team" pathname="/admin/team" loadAccess={load}>
        <Page />
      </ConsoleShell>,
    );
    await screen.findByRole("heading", { name: "The page" });
    expect(pageMounted).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event(ACTIVE_TEAM_EVENT));
    await waitFor(() => expect(pageMounted).toHaveBeenCalledTimes(2));
  });
});
