// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true},"width":1280,"height":800}
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { PREFERENCES_PATH } from "../../lib/shell/preferences";
import { RAIL_WIDTH_VAR } from "../../lib/shell/rail-width";
import { must } from "../../lib/testing/must";
import { DESKTOP_WIDTH, resizeWindow } from "../../lib/testing/viewport";
import { BRIDGE_ATTACHED_ATTR } from "../apps/app-frame";
import { chatRequests, composer, openApp } from "../chat/testing";
import { PICKER_RAIL_PX } from "./rail-pickers";

/**
 * KOBE-460 (spec MA3 as amended 2026-10-20), KOBE-1129 (WR-3, WR-4): one Workspace Rail section
 * per live app a site admin placed in the rail (KOBE-531), in order; an open section runs its app
 * live (the cards' frame route and bridge) and a closed one runs nothing. Its `ui/message` fills
 * the draft on screen and never sends, its context is a chip there, and its calls name the thread
 * on screen. Which sections are open is kept per member per Workspace on the server; the older
 * Apps tab and picker preferences decide the first visit.
 */
let fake: FakeKaiju;

afterEach(() => {
  cleanup();
  resizeWindow(DESKTOP_WIDTH);
  vi.unstubAllGlobals();
});

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
  resizeWindow(DESKTOP_WIDTH);
});

const CONNECTOR = "11111111-1111-4111-8111-111111111111";
const app = (n: string, title: string, placement = "chat") => ({
  appId: n.repeat(64),
  connectorId: CONNECTOR,
  connectorName: "Catalyst",
  iconUrl: null,
  tool: `open_${n}`,
  title,
  uri: `ui://catalyst/${n}`,
  sha256: "e".repeat(64),
  placement,
});
const EXPLORER = app("a", "Lakehouse Explorer");
const PICKER = app("b", "Lakehouse Picker", "rail");
const QUERY_PICKER = app("c", "query picker", "rail");
/** Named like a picker, placed as a chat card: the name no longer counts (KOBE-531 ac-6). */
const NAMED_PICKER = app("d", "Column Picker");
const PICKER_FRAME = "Lakehouse Picker (app from Catalyst)";

function answered() {
  const t = fake.addThread("Tables");
  const u = fake.addEntry(t, null, { role: "user", content: "hello" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "hi" }] });
  return t;
}

/** An app's section header in the Workspace Rail. */
const header = (title: string) =>
  screen.findByRole("button", { name: new RegExp(`^${title}`) }, { timeout: 4_000 });
/** Opens (or closes) an app's section and returns its panel. */
async function toggleApp(title: string): Promise<HTMLElement> {
  const button = await header(title);
  fireEvent.click(button);
  return must(document.getElementById(must(button.getAttribute("aria-controls"))));
}
const layoutPuts = () =>
  fake.requests.filter((r) => r.method === "PUT" && r.path === "/v1/team/workspace-rail");
const puts = () => fake.requests.filter((r) => r.method === "PUT" && r.path === PREFERENCES_PATH);
const appCalls = () =>
  fake.requests.filter((r) => r.method === "POST" && /^\/v1\/team\/apps\/.+\/calls$/.test(r.path));
/** The picker's opening calls (its opening tool with `{}`), and the calls it makes itself. */
const openings = () =>
  appCalls().filter((r) => (r.body as { tool?: unknown }).tool === PICKER.tool);
const ownCalls = () =>
  appCalls().filter((r) => (r.body as { tool?: unknown }).tool !== PICKER.tool);
const messages = () => chatRequests(fake, "POST").filter((r) => r.path.endsWith("/messages"));
const railVar = () =>
  must(
    document.querySelector<HTMLElement>('[data-shell-region="rail"]')?.parentElement,
  ).style.getPropertyValue(RAIL_WIDTH_VAR);

const settled = () =>
  waitFor(
    () =>
      expect(
        screen.getByRole("complementary", { name: "Workspace Rail" }).hasAttribute("data-settled"),
      ).toBe(true),
    { timeout: 4_000 },
  );
/** Lets React finish the work a sent message or a click started (no fixed wait). */
const flush = () => act(async () => {});
/** Waits until an app frame is up and Kaiju's bridge listens to it: its opening is done. */
const bridgeUp = (title: string) =>
  waitFor(
    () => expect(must(screen.queryByTitle(title)).hasAttribute(BRIDGE_ATTACHED_ATTR)).toBe(true),
    { timeout: 4_000 },
  );

/** The picker's frame, with a stand-in window to talk as the app. */
async function pickerWindow() {
  // Once Kaiju's bridge listens: a message posted before is lost (KOBE-415).
  const frame = await waitFor(
    () => {
      const f = must(screen.queryByTitle(PICKER_FRAME));
      expect(f.hasAttribute(BRIDGE_ATTACHED_ATTR)).toBe(true);
      return f as HTMLIFrameElement;
    },
    { timeout: 4_000 },
  );
  const child = { postMessage: vi.fn() } as unknown as Window;
  Object.defineProperty(frame, "contentWindow", { value: child, configurable: true });
  const send = (data: unknown) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data, source: child, origin: "null" }));
    });
  const replies = () =>
    (child.postMessage as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as unknown);
  return { frame, send, replies };
}

const uiMessage = (text: string) => ({
  jsonrpc: "2.0",
  id: 7,
  method: "ui/message",
  params: { role: "user", content: [{ type: "text", text }] },
});

describe("app sections (KOBE-1129 WR-4)", () => {
  it("has no app section when no app is placed in the rail (KOBE-531)", async () => {
    fake.teamApps = [EXPLORER, NAMED_PICKER];
    openApp(fake, answered());
    await settled();
    expect(document.querySelector('[data-kaiju-section^="app:"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /^Lakehouse Explorer/ })).toBeNull();
  });

  it("lists one section per placed app, in order, closed on a first visit", async () => {
    fake.teamApps = [EXPLORER, PICKER, QUERY_PICKER, NAMED_PICKER];
    openApp(fake, answered());
    await settled();
    const ids = [...document.querySelectorAll("[data-kaiju-section]")]
      .filter((el) => !el.hasAttribute("hidden"))
      .map((el) => el.getAttribute("data-kaiju-section"));
    expect(ids.filter((id) => id?.startsWith("app:"))).toEqual([
      `app:${PICKER.appId}`,
      `app:${QUERY_PICKER.appId}`,
    ]);
    expect((await header("Lakehouse Picker")).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTitle(PICKER_FRAME)).toBeNull();
    expect(appCalls()).toEqual([]);
  });

  it("runs the app while its section is open, saved per member; closing removes the frame", async () => {
    fake.teamApps = [EXPLORER, PICKER];
    openApp(fake, answered());
    await settled();
    await toggleApp("Lakehouse Picker");
    const frame = await waitFor(() => must(screen.queryByTitle(PICKER_FRAME)) as HTMLIFrameElement);
    // The cards' frame route and sandbox (ac-6).
    expect(frame.getAttribute("src")).toBe(
      `/v1/team/apps/${PICKER.appId}/frame?team=${fake.teamId}&sha256=${PICKER.sha256}`,
    );
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(must(frame.closest("[data-kaiju-rail-picker]"))).toBeTruthy();
    await waitFor(
      () =>
        expect((fake.railLayout as { open?: string[] } | null)?.open).toContain(
          `app:${PICKER.appId}`,
        ),
      { timeout: 3_000 },
    );
    await toggleApp("Lakehouse Picker");
    await waitFor(() => expect(screen.queryByTitle(PICKER_FRAME)).toBeNull());
    await waitFor(
      () =>
        expect((fake.railLayout as { open?: string[] } | null)?.open).not.toContain(
          `app:${PICKER.appId}`,
        ),
      { timeout: 3_000 },
    );
    expect(layoutPuts().length).toBeGreaterThanOrEqual(1);
    // The older picker preference is no longer written.
    expect(fake.preferences["rail_picker"]).toBeUndefined();
  });

  it("opens the stored layout's app sections on load", async () => {
    fake.teamApps = [EXPLORER, PICKER];
    fake.railLayout = { open: ["my-files", `app:${PICKER.appId}`], sizes: {} };
    openApp(fake, answered());
    expect(await screen.findByTitle(PICKER_FRAME, undefined, { timeout: 4_000 })).toBeTruthy();
  });

  it("migrates a last tab of Apps: the remembered picker's section opens (WR-3)", async () => {
    const OTHER_FRAME = "query picker (app from Catalyst)";
    fake.teamApps = [PICKER, QUERY_PICKER];
    fake.preferences = { rail_picker: QUERY_PICKER.appId, rail_tab: "apps" };
    openApp(fake, answered());
    expect(await screen.findByTitle(OTHER_FRAME, undefined, { timeout: 4_000 })).toBeTruthy();
    await bridgeUp(OTHER_FRAME);
    const tools = appCalls().map((r) => (r.body as { tool: string }).tool);
    expect(tools).toEqual([QUERY_PICKER.tool]);
    // Nothing is saved until the member changes something.
    expect(layoutPuts()).toEqual([]);
  });

  it("migrates a remembered None: no app section opens (WR-3)", async () => {
    fake.teamApps = [PICKER, QUERY_PICKER];
    fake.preferences = { rail_picker: null, rail_tab: "apps" };
    openApp(fake, answered());
    await settled();
    expect((await header("Lakehouse Picker")).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTitle(PICKER_FRAME)).toBeNull();
    expect(appCalls()).toEqual([]);
  });

  it("migrates a last tab of Apps with no choice: the first app opens (KOBE-461)", async () => {
    fake.teamApps = [EXPLORER, PICKER, QUERY_PICKER];
    fake.preferences = { rail_tab: "apps" };
    openApp(fake, answered());
    expect(await screen.findByTitle(PICKER_FRAME, undefined, { timeout: 4_000 })).toBeTruthy();
    await bridgeUp(PICKER_FRAME);
    expect(openings()).toHaveLength(1);
  });
});

describe("the live picker (KOBE-460 ac-4, ac-6)", () => {
  it("fills the composer of the thread on screen, never sends, and its calls name that thread", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    const t = answered();
    openApp(fake, t);
    const picker = await pickerWindow();
    const box = (await composer()) as HTMLTextAreaElement;
    await picker.send(uiMessage("Use table `c.n.t`"));
    await waitFor(() => expect(box.value).toBe("Use table `c.n.t`"));
    await waitFor(() =>
      expect(picker.replies()).toContainEqual({ jsonrpc: "2.0", id: 7, result: {} }),
    );
    expect(document.querySelector("[data-kaiju-app-insert-from]")?.textContent).toContain(
      "From Lakehouse Picker",
    );
    await flush();
    expect(messages()).toEqual([]);
    expect(box.value).toBe("Use table `c.n.t`");

    await picker.send({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "list_catalog_namespaces", arguments: {} },
    });
    await waitFor(() => expect(ownCalls()).toHaveLength(1));
    expect(must(ownCalls()[0]).body).toEqual({
      tool: "list_catalog_namespaces",
      arguments: {},
      thread_id: t,
    });
  });

  it("puts its context as a removable chip in the draft on screen", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    openApp(fake, answered());
    const picker = await pickerWindow();
    await composer();
    await picker.send({
      jsonrpc: "2.0",
      id: 9,
      method: "ui/update-model-context",
      params: { content: [{ type: "text", text: "Table c.n.t" }] },
    });
    expect(await screen.findByText(/Context from Lakehouse Picker/)).toBeTruthy();
    expect(messages()).toEqual([]);
  });

  it("fills the new-conversation draft, and its calls name no thread", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    openApp(fake);
    const picker = await pickerWindow();
    const box = (await composer()) as HTMLTextAreaElement;
    await picker.send(uiMessage("Use table `c.n.t`"));
    await waitFor(() => expect(box.value).toBe("Use table `c.n.t`"));
    await picker.send({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "list_catalog_namespaces", arguments: {} },
    });
    await waitFor(() => expect(ownCalls()).toHaveLength(1));
    expect(must(ownCalls()[0]).body).toEqual({ tool: "list_catalog_namespaces", arguments: {} });
    expect(chatRequests(fake, "POST")).toEqual([]);
  });

  it("is not run in a new conversation whose draft turned its connector off", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    fake.chatConnectors.push({ connector_id: CONNECTOR, name: "Catalyst", problem: null });
    openApp(fake);
    await screen.findByTitle(PICKER_FRAME, undefined, { timeout: 4_000 });
    const user = userEvent.setup();
    (await screen.findByRole("button", { name: "Add to your message" })).focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    within(menu)
      .getByRole("menuitem", { name: /^Connectors/ })
      .focus();
    await user.keyboard("{ArrowRight}");
    const sub = await screen.findByRole("menu", { name: "Connectors" });
    await user.click(await within(sub).findByRole("menuitemcheckbox", { name: /Catalyst/ }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTitle(PICKER_FRAME)).toBeNull());
    expect(screen.getByText(/Catalyst is off in this conversation/)).toBeTruthy();
  });

  it("says so when a call finds the connector off in this conversation", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    openApp(fake, answered());
    const picker = await pickerWindow();
    fake.appCallError = {
      status: 403,
      code: "connector_off",
      message: "This app's connector is off in this conversation.",
    };
    await picker.send({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "list_catalog_namespaces", arguments: {} },
    });
    expect(
      await screen.findByText(/Catalyst is off in this conversation/, undefined, {
        timeout: 4_000,
      }),
    ).toBeTruthy();
  });
});

const initialized = { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} };
const ROWS = { content: [{ type: "text", text: "rows" }] };

describe("the picker's opening tool result (KOBE-460 fix: Loading catalogs…)", () => {
  it("calls the app's opening tool with {} naming the thread, then gives the frame its input and result", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    const t = answered();
    openApp(fake, t);
    const picker = await pickerWindow();
    expect(openings().map((r) => r.body)).toEqual([
      { tool: PICKER.tool, arguments: {}, thread_id: t },
    ]);
    await picker.send(initialized);
    await waitFor(() =>
      expect(picker.replies()).toEqual([
        { jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: {} } },
        { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: ROWS },
      ]),
    );
    // Nothing is stored or written to a thread: no card, no message.
    expect(fake.requests.filter((r) => r.path.includes("app-cards"))).toEqual([]);
    expect(messages()).toEqual([]);
  });

  it("names no thread in a new conversation", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    openApp(fake);
    await pickerWindow();
    expect(openings().map((r) => r.body)).toEqual([{ tool: PICKER.tool, arguments: {} }]);
  });

  it("calls once per opening, and again when the section opens again", async () => {
    fake.teamApps = [PICKER];
    openApp(fake, answered());
    await settled();
    await toggleApp("Lakehouse Picker");
    await pickerWindow();
    await flush();
    expect(openings()).toHaveLength(1);
    await toggleApp("Lakehouse Picker");
    await waitFor(() => expect(screen.queryByTitle(PICKER_FRAME)).toBeNull());
    await toggleApp("Lakehouse Picker");
    await pickerWindow();
    await flush();
    expect(openings()).toHaveLength(2);
  });

  it("Reload in the section's header loads the app again", async () => {
    fake.teamApps = [PICKER];
    fake.railLayout = { open: [`app:${PICKER.appId}`], sizes: {} };
    openApp(fake, answered());
    await pickerWindow();
    await flush();
    expect(openings()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Reload Lakehouse Picker" }));
    await pickerWindow();
    await flush();
    expect(openings()).toHaveLength(2);
  });

  it("shows a short error with a retry when the opening call fails, not a spinner", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    fake.appCallError = {
      status: 502,
      code: "upstream_error",
      message: "Catalyst did not answer.",
    };
    openApp(fake, answered());
    const retry = await screen.findByRole("button", { name: "Retry" }, { timeout: 4_000 });
    expect(screen.getByText(/Lakehouse Picker could not be opened/)).toBeTruthy();
    expect(screen.queryByTitle(PICKER_FRAME)).toBeNull();
    fake.appCallError = null;
    fireEvent.click(retry);
    const picker = await pickerWindow();
    expect(openings()).toHaveLength(2);
    await picker.send(initialized);
    await waitFor(() =>
      expect(picker.replies()).toContainEqual({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: ROWS,
      }),
    );
  });

  it("shows the connector-off note when the opening call finds the connector off here", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    fake.appCallError = {
      status: 403,
      code: "connector_off",
      message: "This app's connector is off in this conversation.",
    };
    openApp(fake, answered());
    expect(
      await screen.findByText(/Catalyst is off in this conversation/, undefined, {
        timeout: 4_000,
      }),
    ).toBeTruthy();
    expect(screen.queryByTitle(PICKER_FRAME)).toBeNull();
  });

  it("treats an opening result marked isError as a failed open", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    fake.appCallResult = { isError: true, content: [{ type: "text", text: "boom" }] };
    openApp(fake, answered());
    expect(await screen.findByRole("button", { name: "Retry" }, { timeout: 4_000 })).toBeTruthy();
    expect(screen.queryByTitle(PICKER_FRAME)).toBeNull();
  });
});

describe("the picker's opening, more cases (review LOW-2)", () => {
  it("re-reads the apps list when the opening finds the app no longer available", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_picker: PICKER.appId, rail_tab: "apps" };
    fake.appCallError = { status: 404, code: "app_not_available", message: "Gone." };
    // The app goes away as the call is refused: only a read after the refusal can see it.
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const res = await fake.fetch(...args);
      if (String(args[0] instanceof Request ? args[0].url : args[0]).includes("/calls")) {
        fake.teamApps = [];
      }
      return res;
    });
    openApp(fake, answered());
    await waitFor(() => expect(openings()).toHaveLength(1), { timeout: 4_000 });
    // Re-read: the picker is gone, and so is the section.
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Picker" })).toBeNull(), {
      timeout: 4_000,
    });
    expect(screen.queryByTitle(PICKER_FRAME)).toBeNull();
  });

  it("two app sections open at once each open with their own result, once each", async () => {
    const OTHER_FRAME = "query picker (app from Catalyst)";
    fake.teamApps = [PICKER, QUERY_PICKER];
    fake.railLayout = { open: [`app:${PICKER.appId}`, `app:${QUERY_PICKER.appId}`], sizes: {} };
    openApp(fake, answered());
    expect(await screen.findByTitle(OTHER_FRAME, undefined, { timeout: 4_000 })).toBeTruthy();
    expect(await screen.findByTitle(PICKER_FRAME, undefined, { timeout: 4_000 })).toBeTruthy();
    await bridgeUp(OTHER_FRAME);
    await bridgeUp(PICKER_FRAME);
    const tools = appCalls().map((r) => (r.body as { tool: string }).tool);
    expect(tools.filter((t) => t === QUERY_PICKER.tool)).toHaveLength(1);
    expect(tools.filter((t) => t === PICKER.tool)).toHaveLength(1);
  });
});

describe("the rail's width with an app section open (KOBE-460 ac-5)", () => {
  it("widens to at least 400 px while an app section is open, and closing restores it", async () => {
    fake.teamApps = [PICKER];
    openApp(fake, answered());
    await settled();
    expect(railVar()).toBe("");
    await toggleApp("Lakehouse Picker");
    await waitFor(() => expect(railVar()).toBe(`${PICKER_RAIL_PX}px`));
    // Not the member's width: nothing about it is saved.
    expect(fake.preferences["rail_width"]).toBeUndefined();
    await toggleApp("Lakehouse Picker");
    await waitFor(() => expect(railVar()).toBe(""));
  });

  it("keeps a member's wider width", async () => {
    fake.teamApps = [PICKER];
    fake.preferences = { rail_width: 480 };
    openApp(fake, answered());
    await waitFor(() => expect(railVar()).toBe("480px"));
    await toggleApp("Lakehouse Picker");
    expect(await screen.findByTitle(PICKER_FRAME, undefined, { timeout: 4_000 })).toBeTruthy();
    expect(railVar()).toBe("480px");
    await toggleApp("Lakehouse Picker");
    await waitFor(() => expect(railVar()).toBe("480px"));
  });

  it("does not run nor widen while the rail is collapsed (WR-4)", async () => {
    fake.teamApps = [PICKER];
    fake.railLayout = { open: [`app:${PICKER.appId}`], sizes: {} };
    fake.preferences = { rail_collapsed: true };
    openApp(fake, answered());
    await settled();
    await flush();
    expect(screen.queryByTitle(PICKER_FRAME)).toBeNull();
    expect(railVar()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Show Lakehouse Picker" }));
    expect(await screen.findByTitle(PICKER_FRAME, undefined, { timeout: 4_000 })).toBeTruthy();
    await waitFor(() => expect(railVar()).toBe(`${PICKER_RAIL_PX}px`));
  });
});
