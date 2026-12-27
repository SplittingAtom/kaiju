// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true},"width":1280,"height":800}
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { DESKTOP_WIDTH, resizeWindow } from "../../lib/testing/viewport";
import { openApp } from "../chat/testing";

/**
 * KOBE-440 (MA-6, spec MA3, MA8, MA11): a launched app card renders in the conversation under a
 * header saying who opened it; an app missing only the member's key shows "Add your key" in the
 * rail. The web app launches no cards since KOBE-975 (Chris 2026-12-12): a card app opens when the
 * agent calls its tool; cards launched before (or through the API) still render.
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
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly cb: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never);
      }
      disconnect() {}
      unobserve() {}
    },
  );
});

const APP = {
  appId: "a".repeat(64),
  connectorId: "11111111-1111-4111-8111-111111111111",
  connectorName: "Catalyst",
  iconUrl: null,
  tool: "open_lakehouse_explorer",
  title: "Lakehouse Explorer",
  uri: "ui://catalyst/lakehouse-explorer",
  sha256: "e".repeat(64),
};
const FRAME = "Lakehouse Explorer (app from Catalyst)";

function answered() {
  const t = fake.addThread("Tables");
  const u = fake.addEntry(t, null, { role: "user", content: "hello" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "hi" }] });
  return t;
}

/** The rail's Apps tab (KOBE-448: beside Files), chosen. */
/** The "Add your key" hints under the Workspace Rail's sections (KOBE-1129, WR-4). */
async function keyHints(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-kaiju-rail-key-hints]");
    if (el === null) throw new Error("no key hints yet");
    return el;
  });
}

describe("app cards in the conversation (KOBE-440)", () => {
  it("renders a launched card with its app, under a header saying the member opened it", async () => {
    const t = answered();
    fake.addAppCard(t, APP);
    openApp(fake, t);
    const card = await waitFor(() => must(document.querySelector("[data-kaiju-app-card-entry]")), {
      timeout: 4_000,
    });
    await waitFor(() =>
      expect(card.textContent).toContain("You opened Lakehouse Explorer from Catalyst"),
    );
    await waitFor(() => expect(within(card as HTMLElement).getByTitle(FRAME)).toBeTruthy());
  });

  it("a card waiting for a run (launched through the API) shows nothing until it is inserted (KOBE-975)", async () => {
    const t = answered();
    // The server lists a waiting card; the web has no chip, notice or launcher for it any more.
    fake.appResults.set(t, [fake.cardView(APP, "ref-waiting", null, true)]);
    openApp(fake, t);
    await screen.findByText("hi");
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.queryByText(/waits for the run/)).toBeNull();
    expect(document.querySelector("[data-kaiju-queued-apps]")).toBeNull();
    expect(document.querySelector("[data-kaiju-app-card-entry]")).toBeNull();
    expect(screen.queryByTitle(FRAME)).toBeNull();
  });

  it("shows the text card's reason to a viewer who gets text", async () => {
    const t = answered();
    fake.addAppCard(t, APP);
    fake.appResults.set(
      t,
      (fake.appResults.get(t) ?? []).map((v) => ({ ...v, view: "text", reason: "no_access" })),
    );
    openApp(fake, t);
    expect(await screen.findByText("Connect Catalyst to use this app.")).toBeTruthy();
    expect(screen.queryByTitle(FRAME)).toBeNull();
  });
});

describe("the Workspace Rail's apps (KOBE-440, KOBE-1129; no launcher since KOBE-975)", () => {
  it("has no app section without apps, and says 'Add your key' when only the member's key is missing (ac-1)", async () => {
    openApp(fake, answered());
    await screen.findByLabelText("Message");
    // WR-4: no app section where no app is placed in the rail.
    expect(document.querySelector('[data-kaiju-section^="app:"]')).toBeNull();
    expect(document.querySelector("[data-kaiju-rail-key-hints]")).toBeNull();
    cleanup();
    fake.teamAppsNeedKey = [
      { connectorId: APP.connectorId, connectorName: "Catalyst", title: "Lakehouse Explorer" },
    ];
    openApp(fake, answered());
    const section = await keyHints();
    const link = within(section).getByRole("link", { name: /Add your key/ });
    expect(link.getAttribute("href")).toBe("/me/connectors");
    expect(section.textContent).toContain("Catalyst");
    expect(within(section).queryByRole("button", { name: /Open Lakehouse Explorer/ })).toBeNull();
  });
});
