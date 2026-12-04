// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { getChunks } from "@codemirror/merge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARTIFACT_FRAME_SANDBOX, artifactFrameUrl } from "../../lib/chat/artifacts";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { openApp } from "./testing";

/**
 * KOBE-878 (html-iteration HI9): the artifact's version arrows get Compare with previous and a
 * version picker; two versions open in the same tabs as a proposal (New version, Diffs, Old
 * version). HTML renders only in the artifact frame route (never `srcdoc`); Markdown renders
 * safely; other kinds get Diffs alone.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  const settings = (window as unknown as { happyDOM?: { settings: Record<string, boolean> } })
    .happyDOM?.settings;
  if (settings) {
    settings.disableIframePageLoading = true;
    settings.handleDisabledFileLoadingAsSuccess = true;
  }
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function threadWith(artifact: Parameters<FakeKaiju["addArtifact"]>[1]) {
  const t = fake.addThread("Reports");
  const u = fake.addEntry(t, null, { role: "user", content: "make it" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  const id = fake.addArtifact(t, artifact);
  return { t, id };
}

async function openFromList(title: string) {
  const user = userEvent.setup();
  const list = await screen.findByRole("navigation", {
    name: "Artifacts and files in this conversation",
  });
  await user.click(within(list).getByRole("button", { name: `Open artifact ${title}` }));
  const panel = await screen.findByRole("region", { name: title });
  return { user, panel };
}

async function editorView(label: string): Promise<EditorView> {
  const content = await screen.findByLabelText(label);
  return must(EditorView.findFromDOM(content as HTMLElement));
}

describe("Compare artifact versions (878 ac-1)", () => {
  it("Compare with previous shows the HTML versions in the artifact frame and the code in Diffs", async () => {
    const { t, id } = threadWith({
      kind: "html",
      title: "Itinerary",
      versions: ["<p>one</p>\n", "<p>one</p>\n<p>two</p>\n", "<p>three</p>\n"],
    });
    openApp(fake, t);
    const { user, panel } = await openFromList("Itinerary");
    await within(panel).findByText("Version 3 of 3");
    await user.click(within(panel).getByRole("button", { name: "Previous version" }));
    await user.click(within(panel).getByRole("button", { name: "Compare with previous" }));
    const compare = await within(panel).findByRole("region", {
      name: "Version 2 compared with version 1",
    });
    const tabs = within(compare).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["New version", "Diffs", "Old version"]);
    const shown = () => must(within(compare).getByRole("tabpanel"));
    const next = must(shown().querySelector("iframe"));
    expect(next.getAttribute("src")).toBe(artifactFrameUrl(id, 2, fake.teamId));
    expect(next.getAttribute("sandbox")).toBe(ARTIFACT_FRAME_SANDBOX);
    expect(next.hasAttribute("srcdoc")).toBe(false);
    await user.click(within(compare).getByRole("tab", { name: "Old version" }));
    expect(must(shown().querySelector("iframe")).getAttribute("src")).toBe(
      artifactFrameUrl(id, 1, fake.teamId),
    );
    await user.click(within(compare).getByRole("tab", { name: "Diffs" }));
    const view = await editorView("Changes from version 1 to version 2 of Itinerary");
    expect(view.state.doc.toString()).toBe("<p>one</p>\n<p>two</p>\n");
    await waitFor(() => expect(getChunks(view.state)?.chunks).toHaveLength(1));
    await user.click(within(compare).getByRole("button", { name: "Close Compare" }));
    expect(within(panel).queryByRole("region", { name: /compared with/ })).toBeNull();
    expect(within(panel).getByText("Version 2 of 3")).toBeTruthy();
  });

  it("the picker compares the shown version with any other; the first version has no previous", async () => {
    const { t } = threadWith({
      kind: "markdown",
      title: "Plan",
      versions: ["# One\n", "# Two\n", "# Three\n"],
    });
    openApp(fake, t);
    const { user, panel } = await openFromList("Plan");
    await within(panel).findByText("Version 3 of 3");
    await user.selectOptions(
      within(panel).getByRole("combobox", { name: "Compare with version" }),
      "1",
    );
    const compare = await within(panel).findByRole("region", {
      name: "Version 3 compared with version 1",
    });
    expect(await within(compare).findByRole("heading", { name: "Three" })).toBeTruthy();
    await user.click(within(compare).getByRole("tab", { name: "Old version" }));
    expect(within(compare).getByRole("heading", { name: "One" })).toBeTruthy();
    await user.click(within(compare).getByRole("button", { name: "Close Compare" }));
    await user.click(within(panel).getByRole("button", { name: "Previous version" }));
    await user.click(within(panel).getByRole("button", { name: "Previous version" }));
    expect(
      within(panel).getByRole("button", { name: "Compare with previous" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("other kinds compare in Diffs alone", async () => {
    const { t } = threadWith({
      kind: "code",
      title: "Data",
      language: "json",
      versions: ['{"a":1}', '{"a":2}'],
    });
    openApp(fake, t);
    const { user, panel } = await openFromList("Data");
    await within(panel).findByText("Version 2 of 2");
    await user.click(within(panel).getByRole("button", { name: "Compare with previous" }));
    const compare = await within(panel).findByRole("region", {
      name: "Version 2 compared with version 1",
    });
    expect(within(compare).queryByRole("tablist")).toBeNull();
    const view = await editorView("Changes from version 1 to version 2 of Data");
    expect(view.state.doc.toString()).toBe('{"a":2}');
  });

  it("an artifact with one version offers no Compare", async () => {
    const { t } = threadWith({ kind: "markdown", title: "Solo", versions: ["x"] });
    openApp(fake, t);
    const { panel } = await openFromList("Solo");
    await within(panel).findByText("Version 1 of 1");
    expect(within(panel).queryByRole("button", { name: "Compare with previous" })).toBeNull();
    expect(within(panel).queryByRole("combobox", { name: "Compare with version" })).toBeNull();
  });
});
