// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true},"width":1280,"height":800}
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { DESKTOP_WIDTH, resizeWindow } from "../../lib/testing/viewport";
import { openApp } from "../chat/testing";

/**
 * KOBE-1134: each app section's header and its collapsed-strip icon show the app's own icon from
 * the rail apps list (`icon`), checked again on the page; without one (or one the check refuses)
 * the generic app icon.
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

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const SAFE = `<svg ${NS} viewBox="0 0 8 8" fill="currentColor"><path d="M1 1h6v6z" fill="currentColor"/></svg>`;
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const app = (n: string, title: string, icon: unknown) => ({
  appId: n.repeat(64),
  connectorId: "11111111-1111-4111-8111-111111111111",
  connectorName: "Catalyst",
  iconUrl: icon === undefined ? null : "https://icons.test/i",
  ...(icon === undefined ? {} : { icon }),
  tool: `open_${n}`,
  title,
  uri: `ui://catalyst/${n}`,
  sha256: "e".repeat(64),
  placement: "rail",
});

function answered() {
  const t = fake.addThread("Tables");
  const u = fake.addEntry(t, null, { role: "user", content: "hello" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "hi" }] });
  return t;
}

/** The icon kind in an app section's header and in its strip button. */
function icons(appId: string) {
  const id = `app:${appId}`;
  const header = must(document.querySelector(`[data-kaiju-section-header="${id}"]`));
  const strip = must(document.querySelector(`[data-kaiju-strip-section="${id}"]`));
  const kind = (root: Element) =>
    root.querySelector("[data-kaiju-app-icon]")?.getAttribute("data-kaiju-app-icon");
  return { header: kind(header), strip: kind(strip), headerEl: header, stripEl: strip };
}

describe("app icons in the Workspace Rail (KOBE-1134)", () => {
  it("shows each app's own icon in its section header and strip icon, else the generic one", async () => {
    const svgApp = app("a", "Lakehouse Picker", { svg: SAFE });
    const pngApp = app("b", "Query Picker", { image: PNG });
    const hostile = app("c", "Evil Picker", { svg: `<svg ${NS}><script>alert(1)</script></svg>` });
    const plain = app("d", "Plain Picker", null);
    const older = app("e", "Old Picker", undefined);
    fake.teamApps = [svgApp, pngApp, hostile, plain, older];
    openApp(fake, answered());
    await screen.findByRole("button", { name: /^Lakehouse Picker/ }, { timeout: 4_000 });
    await waitFor(() => expect(icons(svgApp.appId).strip).toBe("svg"), { timeout: 4_000 });

    const svg = icons(svgApp.appId);
    expect(svg.header).toBe("svg");
    expect(svg.headerEl.querySelector("svg path[d='M1 1h6v6z']")).not.toBeNull();
    expect(svg.stripEl.querySelector("svg path[d='M1 1h6v6z']")).not.toBeNull();

    const png = icons(pngApp.appId);
    expect(png).toMatchObject({ header: "image", strip: "image" });
    expect(png.stripEl.querySelector("img")?.getAttribute("src")).toBe(PNG);

    for (const generic of [hostile, plain, older]) {
      expect(icons(generic.appId)).toMatchObject({ header: "generic", strip: "generic" });
    }
    expect(document.querySelector("script")).toBeNull();
    // The strip button keeps its name: the icon itself is decorative.
    expect(screen.getByRole("button", { name: "Show Lakehouse Picker", hidden: true })).toBe(
      svg.stripEl,
    );
  });
});
