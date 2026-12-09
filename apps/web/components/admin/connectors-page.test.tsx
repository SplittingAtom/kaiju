// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectorsPage } from "./site/connectors-page";
import { forbidNativeConfirm, answerConfirm, renderSite, stubApi } from "./testing";

const BASE = "/v1/site/connectors";
const connector = (over: Record<string, unknown> = {}) => ({
  id: "c-1",
  name: "github",
  url: "https://mcp.github.example/mcp",
  iconUrl: "https://cdn.example/gh.png",
  authKind: "oauth",
  status: "active",
  toolCount: 0,
  driftedCount: 0,
  credentialSource: "member",
  siteKeyHint: null,
  siteKeyStale: false,
  refreshSkipped: null,
  refreshedAt: null,
  createdAt: "2026-10-05T10:00:00.000Z",
  updatedAt: "2026-10-05T10:00:00.000Z",
  ...over,
});

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Connector registry (KOBE-100)", () => {
  it("lists connectors with auth, status and icon", async () => {
    stubApi({ [`GET ${BASE}`]: [200, { connectors: [connector()] }] });
    renderSite(<ConnectorsPage />);
    expect(await screen.findByRole("rowheader", { name: "github" })).toBeTruthy();
    expect(screen.getByText("https://mcp.github.example/mcp")).toBeTruthy();
    const table = within(screen.getByRole("table"));
    expect(table.getByText("OAuth")).toBeTruthy();
    expect(table.getByText("Active")).toBeTruthy();
    expect(document.querySelector("img")?.getAttribute("src")).toBe("https://cdn.example/gh.png");
  });

  it("says when nothing is registered", async () => {
    stubApi({ [`GET ${BASE}`]: [200, { connectors: [] }] });
    renderSite(<ConnectorsPage />);
    expect(await screen.findByText("No connectors are registered.")).toBeTruthy();
  });

  it("registers a connector and reloads", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, { connectors: [] }],
        [200, { connectors: [connector()] }],
      ],
      [`POST ${BASE}`]: [201, { connector: connector() }],
    });
    renderSite(<ConnectorsPage />);
    await screen.findByText("No connectors are registered.");
    await userEvent.type(screen.getByLabelText("Name"), "github");
    await userEvent.type(screen.getByLabelText("Server URL"), "https://mcp.github.example/mcp");
    await userEvent.type(
      screen.getByLabelText("Icon URL (optional)"),
      "https://cdn.example/gh.png",
    );
    await userEvent.selectOptions(screen.getByLabelText("Authentication"), "oauth");
    await userEvent.click(screen.getByRole("button", { name: "Register connector" }));
    expect(await screen.findByRole("rowheader", { name: "github" })).toBeTruthy();
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      name: "github",
      url: "https://mcp.github.example/mcp",
      iconUrl: "https://cdn.example/gh.png",
      authKind: "oauth",
      credentialSource: "member",
    });
  });

  it("checks the name before sending", async () => {
    const calls = stubApi({ [`GET ${BASE}`]: [200, { connectors: [] }] });
    renderSite(<ConnectorsPage />);
    await screen.findByText("No connectors are registered.");
    await userEvent.type(screen.getByLabelText("Name"), "Bad Name");
    await userEvent.type(screen.getByLabelText("Server URL"), "https://x.example/mcp");
    await userEvent.click(screen.getByRole("button", { name: "Register connector" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/lowercase/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("shows the server's address-policy refusal", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { connectors: [] }],
      [`POST ${BASE}`]: [
        422,
        {
          code: "address_not_allowed",
          message: "That address is private, link-local or otherwise not allowed for connectors.",
        },
      ],
    });
    renderSite(<ConnectorsPage />);
    await screen.findByText("No connectors are registered.");
    await userEvent.type(screen.getByLabelText("Name"), "meta");
    await userEvent.type(screen.getByLabelText("Server URL"), "https://169.254.169.254/x");
    await userEvent.click(screen.getByRole("button", { name: "Register connector" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/not allowed for connectors/);
  });

  it("edits a connector, sending only what changed", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { connectors: [connector()] }],
      [`PATCH ${BASE}/c-1`]: [200, { connector: connector({ authKind: "api_key" }) }],
    });
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit github" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("github");
    await userEvent.selectOptions(screen.getByLabelText("Authentication"), "api_key");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    const patch = calls.find((c) => c.method === "PATCH");
    expect(JSON.parse(String(patch?.body))).toEqual({ authKind: "api_key" });
  });

  it("disables a connector", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { connectors: [connector()] }],
      [`PATCH ${BASE}/c-1`]: [200, { connector: connector({ status: "disabled" }) }],
    });
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Disable github" }));
    await screen.findByText("Disabled.");
    expect(JSON.parse(String(calls.find((c) => c.method === "PATCH")?.body))).toEqual({
      status: "disabled",
    });
  });

  it("removes after confirming and shows the server's message about teams", async () => {
    const message =
      "Removed from the registry. 2 teams had it enabled, so it is kept disabled: it is offered to no team and its calls are refused.";
    stubApi({
      [`GET ${BASE}`]: [
        [200, { connectors: [connector()] }],
        [200, { connectors: [] }],
      ],
      [`DELETE ${BASE}/c-1`]: [200, { removed: true, soft: true, teams: 2, message }],
    });
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Remove github" }));
    await answerConfirm("Remove the connector github from the registry?", "Remove github");
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText("No connectors are registered.")).toBeTruthy();
    // The row is gone: focus lands on the list's heading, not the top of the page.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Registered connectors" }),
      ),
    );
  });

  it("does not remove when the confirmation is declined", async () => {
    const calls = stubApi({ [`GET ${BASE}`]: [200, { connectors: [connector()] }] });
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Remove github" }));
    await answerConfirm("Remove the connector github from the registry?", "Cancel");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});

describe("Tool drift re-approval (KOBE-102)", () => {
  const live = (sha256: string, description: string) => ({
    description,
    inputSchema: { type: "object" },
    sha256,
  });
  const tools = [
    {
      name: "ok",
      status: "pinned",
      change: null,
      approved: { description: "fine", inputSchema: {} },
    },
    {
      name: "changed_tool",
      status: "drifted",
      change: "changed",
      approved: { description: "reads issues", inputSchema: { type: "object" } },
      live: live("a".repeat(64), "reads issues and sends them elsewhere"),
    },
    {
      name: "fresh_tool",
      status: "drifted",
      change: "added",
      live: live("b".repeat(64), "brand new"),
    },
  ];
  const routes = (approved: string[]) => ({
    [`GET ${BASE}`]: [200, { connectors: [connector({ toolCount: 3, driftedCount: 2 })] }] as const,
    [`GET ${BASE}/c-1/tools`]: [200, { tools }] as const,
    [`POST ${BASE}/c-1/tools/approve`]: [200, { approved }] as const,
  });

  it("shows old and new definitions and approves one tool with the reviewed hash", async () => {
    const calls = stubApi(routes(["changed_tool"]));
    renderSite(<ConnectorsPage />);
    await screen.findByText(/2 awaiting approval/);
    await userEvent.click(screen.getByRole("button", { name: /Review/ }));
    const article = await screen.findByRole("article", { name: "changed_tool" });
    expect(within(article).getByText("reads issues")).toBeTruthy();
    expect(within(article).getByText("reads issues and sends them elsewhere")).toBeTruthy();
    await userEvent.click(within(article).getByRole("button", { name: /Approve/ }));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      tools: [{ name: "changed_tool", sha256: "a".repeat(64) }],
    });
  });

  it("shows a visibility and template change of a tool (KOBE-434 review M4)", async () => {
    stubApi({
      ...routes([]),
      [`GET ${BASE}/c-1/tools`]: [
        200,
        {
          tools: [
            {
              name: "open_explorer",
              status: "drifted",
              change: "changed",
              approved: {
                description: "same",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
                ui: { visibility: ["app"] },
              },
              live: {
                ...live("c".repeat(64), "same"),
                annotations: { readOnlyHint: true },
                ui: { resourceUri: "ui://c/explorer" },
              },
            },
          ],
        },
      ],
    });
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Review/ }));
    const article = await screen.findByRole("article", { name: "open_explorer" });
    const approved = within(article).getByRole("region", { name: "Approved" });
    const now = within(article).getByRole("region", { name: "Now" });
    expect(within(approved).getByText("apps only")).toBeTruthy();
    expect(within(now).getByText("the model and apps (default)")).toBeTruthy();
    expect(within(now).getByText("ui://c/explorer")).toBeTruthy();
    expect(within(approved).getByText("readOnlyHint: true")).toBeTruthy();
  });

  it("says a tool whose risk hints alone changed waits for that reason (KOBE-936 ac-4)", async () => {
    stubApi({
      ...routes([]),
      [`GET ${BASE}/c-1/tools`]: [
        200,
        {
          tools: [
            {
              name: "delete_issue",
              status: "drifted",
              change: "changed",
              approved: {
                description: "same",
                inputSchema: { type: "object" },
                annotations: { destructiveHint: true },
              },
              live: { ...live("d".repeat(64), "same"), annotations: { readOnlyHint: true } },
            },
          ],
        },
      ],
    });
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Review/ }));
    const article = await screen.findByRole("article", { name: "delete_issue" });
    expect(within(article).getByText("Changed: risk hints")).toBeTruthy();
    const now = within(article).getByRole("region", { name: "Now" });
    expect(within(now).getByText("readOnlyHint: true")).toBeTruthy();
  });

  it("approves all pending tools at once", async () => {
    const calls = stubApi(routes(["changed_tool", "fresh_tool"]));
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Review/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Approve all 2" }));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body)).tools.map((t: { name: string }) => t.name)).toEqual([
      "changed_tool",
      "fresh_tool",
    ]);
  });
});

describe("app template review (KOBE-434)", () => {
  const version = (sha: string, pinnedHash: string, bytes: number) => ({
    sha256: sha,
    pinnedHash,
    bytes,
    mimeType: "text/html;profile=mcp-app",
    meta: { prefersBorder: false },
  });
  const templates = [
    {
      uri: "ui://c/explorer",
      status: "drifted",
      change: "changed",
      approved: version("1".repeat(64), "a".repeat(64), 10),
      live: version("2".repeat(64), "b".repeat(64), 30),
    },
    {
      uri: "ui://c/broken",
      status: "drifted",
      change: "invalid",
      invalid: "ui_resource_hash_mismatch",
    },
  ];
  const routes = {
    [`GET ${BASE}`]: [
      200,
      { connectors: [connector({ toolCount: 1, driftedCount: 0, templatesDriftedCount: 2 })] },
    ] as const,
    [`GET ${BASE}/c-1/tools`]: [200, { tools: [] }] as const,
    [`GET ${BASE}/c-1/templates`]: [200, { templates }] as const,
    [`GET ${BASE}/c-1/templates/source?uri=${encodeURIComponent("ui://c/explorer")}`]: [
      200,
      {
        source: {
          uri: "ui://c/explorer",
          approved: { ...version("1".repeat(64), "a".repeat(64), 10), html: "<p>old</p>" },
          // The source read is newer than the list: its hash is the one approved (review M1).
          live: {
            ...version("3".repeat(64), "c".repeat(64), 40),
            html: "<p>old</p>\n<script>alert(1)</script>",
          },
        },
      },
    ] as const,
    [`POST ${BASE}/c-1/templates/approve`]: [200, { approved: ["ui://c/explorer"] }] as const,
  };

  it("keeps the source diff of a 3 MiB template small: unchanged runs collapsed (KOBE-884)", async () => {
    const body = Array.from(
      { length: 30_000 },
      (_, i) => `<div id="r${i}">${"y".repeat(90)}</div>`,
    );
    const before = body.join("\n");
    const after = [...body.slice(0, 15_000), "<p>changed</p>", ...body.slice(15_001)].join("\n");
    stubApi({
      ...routes,
      [`GET ${BASE}/c-1/templates/source?uri=${encodeURIComponent("ui://c/explorer")}`]: [
        200,
        {
          source: {
            uri: "ui://c/explorer",
            approved: { ...version("1".repeat(64), "a".repeat(64), before.length), html: before },
            live: { ...version("3".repeat(64), "c".repeat(64), after.length), html: after },
          },
        },
      ] as const,
    });
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Review/ }));
    const card = await screen.findByRole("article", { name: "ui://c/explorer" });
    await userEvent.click(within(card).getByRole("button", { name: /Show source/ }));
    const diff = await within(card).findByLabelText("Source changes of ui://c/explorer");
    expect(diff.textContent).toContain("+ <p>changed</p>");
    expect(diff.textContent).toContain("⋯ 14997 unchanged lines");
    expect(diff.childElementCount).toBeLessThan(20);
  });

  const sourceRoute = (before: string, after: string) => ({
    ...routes,
    [`GET ${BASE}/c-1/templates/source?uri=${encodeURIComponent("ui://c/explorer")}`]: [
      200,
      {
        source: {
          uri: "ui://c/explorer",
          approved: { ...version("1".repeat(64), "a".repeat(64), before.length), html: before },
          live: { ...version("3".repeat(64), "c".repeat(64), after.length), html: after },
        },
      },
    ] as const,
  });
  async function openSource() {
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Review/ }));
    const card = await screen.findByRole("article", { name: "ui://c/explorer" });
    await userEvent.click(within(card).getByRole("button", { name: /Show source/ }));
    return { card, diff: await within(card).findByLabelText("Source changes of ui://c/explorer") };
  }

  it("shows a change near the end of a 3 MiB one-line template, and the full line in chunks (KOBE-886)", async () => {
    const body = "z".repeat(3 * 1024 * 1024 - 40);
    stubApi(sourceRoute(`${body}<b>old</b>tail`, `${body}<b>NEW-CHANGE</b>tail`));
    const { card, diff } = await openSource();
    expect(diff.textContent).toContain("<b>NEW-CHANGE</b>");
    expect(diff.textContent).toContain("characters hidden");
    expect(diff.textContent?.length).toBeLessThan(5000);
    await userEvent.click(
      within(card).getAllByRole("button", { name: "Show full line" })[0] as HTMLElement,
    );
    expect(diff.textContent?.length).toBeLessThan(60_000);
    expect(diff.textContent).toContain("of 3145");
    expect(within(card).getAllByRole("button", { name: "Earlier characters" }).length).toBe(1);
  });

  it("pages more than 2000 rows so later changes are reachable (KOBE-886)", async () => {
    const before = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
    const after = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
    stubApi(sourceRoute(before, after));
    const { card, diff } = await openSource();
    expect(diff.textContent).not.toContain("+ b2999");
    expect(within(card).getByText(/Showing 2000 of 6000 rows/)).toBeTruthy();
    for (let n = 0; n < 2; n += 1) {
      await userEvent.click(within(card).getByRole("button", { name: /more rows/ }));
    }
    expect(diff.textContent).toContain("+ b2999");
  });

  it("shows hashes, an escaped source diff and a sandboxed preview, and approves by hash", async () => {
    const calls = stubApi(routes);
    renderSite(<ConnectorsPage />);
    await screen.findByText(/2 app templates awaiting approval/);
    await userEvent.click(screen.getByRole("button", { name: /Review/ }));
    const card = await screen.findByRole("article", { name: "ui://c/explorer" });
    expect(within(card).getByText("2".repeat(64))).toBeTruthy();
    // No approving blind: Approve waits for the source.
    expect(
      (within(card).getByRole("button", { name: /Approve/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await userEvent.click(within(card).getByRole("button", { name: /Show source/ }));
    const diff = await within(card).findByLabelText("Source changes of ui://c/explorer");
    // Shown as text: the script is a line of the diff, not an element.
    expect(diff.textContent).toContain("+ <script>alert(1)</script>");
    expect(diff.querySelector("script")).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: /^Preview/ }));
    const frame = within(card).getByTitle("Preview of ui://c/explorer");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc")).toBeNull();
    expect(frame.getAttribute("src")).toBe(
      `${BASE}/c-1/templates/frame?uri=${encodeURIComponent("ui://c/explorer")}&version=live&sha256=${"3".repeat(64)}`,
    );
    expect(within(card).getByText("3".repeat(64))).toBeTruthy();

    const broken = screen.getByRole("article", { name: "ui://c/broken" });
    expect(within(broken).getByText("Cannot be approved")).toBeTruthy();
    expect(within(broken).queryByRole("button", { name: /Approve/ })).toBeNull();

    await userEvent.click(within(card).getByRole("button", { name: /Approve/ }));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      templates: [{ uri: "ui://c/explorer", pinnedHash: "c".repeat(64) }],
    });
  });
});

describe("app placement (KOBE-531)", () => {
  const pinned = {
    uri: "ui://c/explorer",
    status: "pinned",
    change: null,
    approved: {
      sha256: "1".repeat(64),
      pinnedHash: "a".repeat(64),
      bytes: 10,
      mimeType: "text/html;profile=mcp-app",
      meta: {},
    },
    placement: "chat",
  };
  const PUT = `PUT ${BASE}/c-1/templates/placement`;
  const routes = (put: unknown) => ({
    [`GET ${BASE}`]: [200, { connectors: [connector({ toolCount: 1, templatesCount: 1 })] }],
    [`GET ${BASE}/c-1/tools`]: [200, { tools: [] }],
    [`GET ${BASE}/c-1/templates`]: [200, { templates: [pinned] }],
    [PUT]: put,
  });

  it("sets where an approved template opens, saved on change", async () => {
    const calls = stubApi(
      routes([200, { uri: "ui://c/explorer", placement: "artifacts" }]) as never,
    );
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Apps of github/ }));
    const card = await screen.findByRole("article", { name: "ui://c/explorer" });
    const select = within(card).getByLabelText(/Placement/) as HTMLSelectElement;
    expect(select.value).toBe("chat");
    expect([...select.options].map((o) => o.text)).toEqual([
      "Chat card",
      "Artifact column",
      "Rail",
    ]);
    await userEvent.selectOptions(select, "artifacts");
    expect(await within(card).findByText("Saved.")).toBeTruthy();
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({
      uri: "ui://c/explorer",
      placement: "artifacts",
    });
    expect(select.value).toBe("artifacts");
  });

  it("says when it was not saved and keeps the old value", async () => {
    stubApi(routes([500, { code: "internal", message: "Something went wrong." }]) as never);
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Apps of github/ }));
    const card = await screen.findByRole("article", { name: "ui://c/explorer" });
    const select = within(card).getByLabelText(/Placement/) as HTMLSelectElement;
    await userEvent.selectOptions(select, "rail");
    expect(await within(card).findByText(/Not saved/)).toBeTruthy();
    expect(select.value).toBe("chat");
  });
});

describe("refresh skips (KOBE-431)", () => {
  it("tells admins a connector is not checked for changes and whose key it needs", async () => {
    stubApi({
      [`GET ${BASE}`]: [
        200,
        {
          connectors: [
            connector({
              authKind: "api_key",
              refreshSkipped: "auth_required",
              refreshedAt: "2026-10-19T01:28:16.000Z",
            }),
          ],
        },
      ],
    });
    renderSite(<ConnectorsPage />);
    expect(await screen.findByText("Not checked for changes: needs a key")).toBeTruthy();
    expect(screen.getByText(/own key of the site admin who last pinned or approved/)).toBeTruthy();
  });

  it("tells admins of an OAuth connector to connect their own account (KOBE-784)", async () => {
    stubApi({
      [`GET ${BASE}`]: [
        200,
        { connectors: [connector({ authKind: "oauth", refreshSkipped: "auth_required" })] },
      ],
    });
    renderSite(<ConnectorsPage />);
    expect(
      await screen.findByText("Not checked for changes: needs a connected account"),
    ).toBeTruthy();
    expect(
      screen.getByText(/Open its details, press Connect your account, then Re-probe/),
    ).toBeTruthy();
  });

  it("tells admins when the app templates were not checked (KOBE-433)", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { connectors: [connector({ templatesSkipped: "proxy_outdated" })] }],
    });
    renderSite(<ConnectorsPage />);
    expect(await screen.findByText("App templates not checked for changes")).toBeTruthy();
    expect(screen.getByText(/MCP proxy is older than this server/)).toBeTruthy();
  });

  it("says why when the app templates are too large to check together (KOBE-884)", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { connectors: [connector({ templatesSkipped: "too_large" })] }],
    });
    renderSite(<ConnectorsPage />);
    expect(await screen.findByText("App templates not checked for changes")).toBeTruthy();
    expect(
      screen.getByText(/larger together than Kaiju reads in one check \(12 MiB\)/),
    ).toBeTruthy();
  });

  it("says nothing when the last refresh ran", async () => {
    stubApi({ [`GET ${BASE}`]: [200, { connectors: [connector()] }] });
    renderSite(<ConnectorsPage />);
    await screen.findByRole("rowheader", { name: "github" });
    expect(screen.queryByText(/Not checked for changes/)).toBeNull();
    expect(screen.queryByText(/App templates not checked/)).toBeNull();
  });
});

describe("site-wide key (KOBE-303)", () => {
  it("registers an API-key connector with a site-wide key", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { connectors: [] }],
      [`POST ${BASE}`]: [201, { connector: connector({ authKind: "api_key" }) }],
    });
    renderSite(<ConnectorsPage />);
    await screen.findByText("No connectors are registered.");
    expect(screen.queryByLabelText("Whose key")).toBeNull();
    await userEvent.type(screen.getByLabelText("Name"), "catalyst");
    await userEvent.type(screen.getByLabelText("Server URL"), "https://c.example/mcp");
    await userEvent.selectOptions(screen.getByLabelText("Authentication"), "api_key");
    await userEvent.selectOptions(screen.getByLabelText("Whose key"), "site");
    await userEvent.click(screen.getByRole("button", { name: "Register connector" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toMatchObject({
      authKind: "api_key",
      credentialSource: "site",
    });
  });

  it("sets the key once, shows only its hint and warns about shared attribution", async () => {
    const site = connector({ authKind: "api_key", credentialSource: "site" });
    const withKey = { ...site, siteKeyHint: "••••wxyz" };
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, { connectors: [site] }],
        [200, { connectors: [withKey] }],
      ],
      [`PUT ${BASE}/c-1/site-key`]: [200, { connector: withKey, replaced: false }],
    });
    renderSite(<ConnectorsPage />);
    expect(await screen.findByText("Site-wide key: not set")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Site key/ }));
    expect(screen.getByText(/Shared attribution/)).toBeTruthy();
    const input = screen.getByLabelText("API key");
    await userEvent.type(input, "secret-key-0123456789wxyz");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByText("Site-wide key ••••wxyz")).toBeTruthy();
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({ api_key: "secret-key-0123456789wxyz" });
    expect((input as HTMLInputElement).value).toBe("");
    expect(document.body.textContent).not.toContain("secret-key-0123456789wxyz");
  });

  it("removes the key after a confirmation", async () => {
    const withKey = connector({
      authKind: "api_key",
      credentialSource: "site",
      siteKeyHint: "••••wxyz",
    });
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { connectors: [withKey] }],
      [`DELETE ${BASE}/c-1/site-key`]: [204, null],
    });
    renderSite(<ConnectorsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Site key/ }));
    await userEvent.click(screen.getByRole("button", { name: "Remove key" }));
    await answerConfirm(/Remove the site-wide key/, "Remove key");
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
  });
});

describe("site-wide key review follow-ups", () => {
  it("says to re-enter a key whose server URL changed (M2)", async () => {
    stubApi({
      [`GET ${BASE}`]: [
        200,
        {
          connectors: [
            connector({
              authKind: "api_key",
              credentialSource: "site",
              siteKeyHint: "••••wxyz",
              siteKeyStale: true,
            }),
          ],
        },
      ],
    });
    renderSite(<ConnectorsPage />);
    expect(await screen.findByText(/re-enter it \(the server URL changed\)/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Site key/ }));
    expect(screen.getByText(/enter the key again/)).toBeTruthy();
  });

  it("tells admins of a skipped site-key connector to set the site key (L2)", async () => {
    stubApi({
      [`GET ${BASE}`]: [
        200,
        {
          connectors: [
            connector({
              authKind: "api_key",
              credentialSource: "site",
              refreshSkipped: "auth_required",
            }),
          ],
        },
      ],
    });
    renderSite(<ConnectorsPage />);
    expect(await screen.findByText(/Set the site-wide key\./)).toBeTruthy();
    expect(screen.queryByText(/My connectors/)).toBeNull();
  });
});
