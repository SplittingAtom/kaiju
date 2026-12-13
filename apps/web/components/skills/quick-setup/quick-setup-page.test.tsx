// @vitest-environment happy-dom
import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../lib/testing/must";
import { stubApi } from "../../admin/testing";
import { QuickSetupPage } from "./quick-setup-page";

const P = "/v1/site/skills/quick-setup";
const tile = (kind: string, id: string, name: string, extra: Record<string, unknown> = {}) => ({
  ref: { kind, skillId: id },
  name,
  description: "",
  semver: "1.2.0",
  verdict: "pass",
  access: null,
  pinMode: null,
  hasManifest: true,
  state: null,
  ...extra,
});
const COLUMNS = {
  catalog: [tile("catalog", "c1", "alpha")],
  team: [tile("team_skill", "t1", "team-notes", { access: "default_on" })],
  mine: [tile("personal", "m1", "my-skill", { hasManifest: false })],
};
const FIELDS = {
  summary: "my summary",
  version: "1.0.0",
  license: "MIT",
  changelog: "Published via QuickSetup",
};
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  op: "add",
  name: "x",
  from: "mine",
  to: "catalog",
  verdict: "pass",
  findings: [],
  findingsDigest: null,
  manifest: null,
  refusal: null,
  ...over,
});
const BASE = {
  [`GET ${P}/status`]: [200, { on: true, until: "2026-12-19T10:00:00Z" }],
  [`GET ${P}/teams`]: [
    200,
    { teams: [{ id: "t-1", name: "Finance", slug: "fin", member: false }] },
  ],
  [`GET ${P}/columns`]: [200, COLUMNS],
  [`GET ${P}/columns?teamId=t-1`]: [200, COLUMNS],
} as const;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("QuickSetup page", () => {
  it("shows three columns, the Workspaces (marking non-membership) and passes axe", async () => {
    stubApi(BASE);
    const { container } = render(<QuickSetupPage />);
    await screen.findByText("alpha");
    for (const name of ["Catalog", "Team", "Mine"]) {
      expect(screen.getByRole("region", { name })).toBeDefined();
    }
    expect(screen.getByRole("option", { name: "Finance (not a member)" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Remove my-skill from Mine" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove alpha from Catalog" })).toBeDefined();
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  });

  it("says Setup mode is off with a link to Settings", async () => {
    stubApi({ ...BASE, [`GET ${P}/status`]: [200, { on: false, until: null }] });
    render(<QuickSetupPage />);
    expect(await screen.findByText(/Setup mode is off/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Site console → Settings" }).getAttribute("href")).toBe(
      "/admin/site/settings",
    );
  });

  it("stages a copy with the keyboard menu, edits the generated manifest, saves and applies", async () => {
    const calls = stubApi({
      ...BASE,
      [`POST ${P}/preview`]: [
        200,
        {
          changes: [
            item("c1", {
              name: "my-skill",
              verdict: "caution",
              findingsDigest: "dig",
              findings: [
                {
                  severity: "caution",
                  rule: "r",
                  file: "SKILL.md",
                  line: 3,
                  message: "Runs a shell",
                },
              ],
              manifest: { generated: true, fields: FIELDS },
            }),
          ],
        },
      ],
      [`POST ${P}/apply`]: [
        200,
        {
          results: [{ id: "c1", ok: true, code: "published", message: "Published my-skill 1.0.0" }],
        },
      ],
    });
    render(<QuickSetupPage />);
    await screen.findByText("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Move my-skill to…" }));
    expect(screen.queryByRole("menuitem", { name: "Move to Catalog" })).toBeNull();
    await userEvent.click(await screen.findByRole("menuitem", { name: "Copy to Catalog" }));
    expect(screen.getByRole("status").textContent).toContain("Staged: copy my-skill to Catalog.");
    const pending = must(screen.getByText("Pending").closest("li"));
    expect(await within(pending).findByLabelText("License")).toBeDefined();
    const save = screen.getByRole("button", { name: "Save" });
    await waitFor(() => expect(screen.getByText(/read the findings first/)).toBeDefined());
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(
      within(pending).getByRole("checkbox", { name: "I've read these findings" }),
    );
    const license = within(pending).getByLabelText("License");
    await userEvent.clear(license);
    await userEvent.type(license, "Apache-2.0");
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(save);
    const dialog = await screen.findByRole("dialog", { name: "Save these changes?" });
    expect(within(dialog).getByText("Scan: Caution")).toBeDefined();
    await userEvent.click(within(dialog).getByRole("button", { name: "Apply changes" }));
    expect(await within(dialog).findByText(/Published my-skill 1.0.0/)).toBeDefined();
    const apply = must(calls.find((c) => c.url === `${P}/apply`));
    expect(JSON.parse(String(apply.body))).toMatchObject({
      changes: [
        {
          id: "c1",
          op: "add",
          to: "catalog",
          acknowledged: "dig",
          manifest: { license: "Apache-2.0" },
        },
      ],
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByText("No changes staged.")).toBeDefined());
  });

  it("copies on drag, moves on Alt-drag, defaults Team access to On by default, and Discard clears", async () => {
    stubApi({
      ...BASE,
      [`POST ${P}/preview`]: [
        200,
        { changes: [item("c1", { name: "alpha", from: "catalog", to: "team" })] },
      ],
    });
    render(<QuickSetupPage />);
    await screen.findByText("alpha");
    await userEvent.selectOptions(screen.getByLabelText("Workspace"), "t-1");
    const alpha = must(screen.getByText("alpha").closest("li"));
    const team = screen.getByRole("region", { name: "Team" });
    fireEvent.dragStart(alpha, { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
    fireEvent.dragOver(team, { dataTransfer: { dropEffect: "" } });
    fireEvent.drop(team, { dataTransfer: {} });
    const pending = must((await screen.findByText("Pending")).closest("li"));
    expect(within(pending).getByText("alpha")).toBeDefined();
    expect(
      ((await within(pending).findByLabelText("Access for alpha")) as HTMLSelectElement).value,
    ).toBe("default_on");
    expect(
      within(screen.getByRole("region", { name: "Catalog" })).getByText("alpha"),
    ).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByText("Pending")).toBeNull();
  });

  it("moves on Alt-drag: the source leaves its column", async () => {
    stubApi({
      ...BASE,
      [`POST ${P}/preview`]: [
        200,
        { changes: [item("c1", { op: "move", name: "alpha", from: "catalog", to: "mine" })] },
      ],
    });
    render(<QuickSetupPage />);
    await screen.findByText("alpha");
    const alpha = must(screen.getByText("alpha").closest("li"));
    const mine = screen.getByRole("region", { name: "Mine" });
    fireEvent.dragStart(alpha, { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
    fireEvent.dragOver(mine, { altKey: true, dataTransfer: { dropEffect: "" } });
    const drop = createEvent.drop(mine, { dataTransfer: {} });
    Object.defineProperty(drop, "altKey", { value: true });
    fireEvent(mine, drop);
    await within(mine).findByText("Pending");
    expect(within(screen.getByRole("region", { name: "Catalog" })).queryByText("alpha")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("move alpha from Catalog to Mine");
  });

  it("refuses a Block scan and shows that it can't be placed", async () => {
    stubApi({
      ...BASE,
      [`POST ${P}/preview`]: [
        200,
        {
          changes: [
            item("c1", {
              verdict: "block",
              refusal: {
                code: "scan_block",
                message: "The scanner blocks this skill: it can't be placed.",
              },
            }),
          ],
        },
      ],
    });
    render(<QuickSetupPage />);
    await screen.findByText("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Move my-skill to…" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Copy to Catalog" }));
    expect(await screen.findByText(/Can't be placed/)).toBeDefined();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("stages a removal and undoes it", async () => {
    stubApi({
      ...BASE,
      [`POST ${P}/preview`]: [
        200,
        { changes: [item("c1", { op: "remove", to: null, from: "catalog" })] },
      ],
    });
    render(<QuickSetupPage />);
    await screen.findByText("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Remove alpha from Catalog" }));
    expect(screen.getByText("Pending removal")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Undo removal of alpha" }));
    expect(screen.queryByText("Pending removal")).toBeNull();
  });

  it("switches to the Setup mode off notice on a 409", async () => {
    stubApi({
      ...BASE,
      [`POST ${P}/preview`]: [409, { code: "setup_mode_off", message: "off" }],
    });
    render(<QuickSetupPage />);
    await screen.findByText("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Remove alpha from Catalog" }));
    expect(await screen.findByText(/Setup mode is off/)).toBeDefined();
  });

  it("asks before installing a deprecated Catalog skill; Cancel stages nothing", async () => {
    const cols = {
      ...COLUMNS,
      catalog: [tile("catalog", "c9", "old-one", { state: "deprecated" })],
    };
    stubApi({
      ...BASE,
      [`GET ${P}/columns`]: [200, cols],
      [`GET ${P}/columns?teamId=t-1`]: [200, cols],
      [`POST ${P}/preview`]: [
        200,
        { changes: [item("c1", { name: "old-one", from: "catalog", to: "team" })] },
      ],
    });
    render(<QuickSetupPage />);
    await screen.findByText("old-one");
    expect(screen.getByText("Deprecated")).toBeDefined();
    await userEvent.selectOptions(screen.getByLabelText("Workspace"), "t-1");
    await userEvent.click(screen.getByRole("button", { name: "Move old-one to…" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Copy to Team" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Pending")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Move old-one to…" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Copy to Team" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Install anyway",
      }),
    );
    expect(await screen.findByText("Pending")).toBeDefined();
  });

  it("keeps failed changes staged after Apply and shows Partly done", async () => {
    stubApi({
      ...BASE,
      [`POST ${P}/preview`]: [
        200,
        {
          changes: [
            item("c1", { name: "my-skill", from: "mine", to: "catalog" }),
            item("c2", { name: "alpha", op: "move", from: "catalog", to: "mine" }),
          ],
        },
      ],
      [`POST ${P}/apply`]: [
        200,
        {
          results: [
            { id: "c1", ok: true, code: "published", message: "Published" },
            { id: "c2", ok: false, code: "partly_done", message: "Copied, source kept" },
          ],
        },
      ],
    });
    render(<QuickSetupPage />);
    await screen.findByText("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Move my-skill to…" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Copy to Catalog" }));
    await userEvent.click(screen.getByRole("button", { name: "Move alpha to…" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Move to Mine" }));
    const save = screen.getByRole("button", { name: "Save" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(save);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Apply changes" }));
    expect(await within(dialog).findByText(/Partly done:/)).toBeDefined();
    expect(within(dialog).getByRole("status")).toBeDefined();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByText("1 staged change.")).toBeDefined());
    expect(screen.getByText("Pending removal")).toBeDefined();
  });
});
