// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { ResourceReadDetails, type ResourceCall } from "./resource-card";
import { openApp } from "./testing";

/**
 * KOBE-1123 (RS-5, spec connector-resources §4.4, CR-8): Pi's resource tools in the chat. The card
 * says what was read from which connector (never Pi's tool name), what the model got (whole,
 * cut by Pi with the full copy in the sandbox, a saved binary, an image thumbnail), the resource's
 * type, size and date from a listing earlier in the conversation, and when a re-read of the same
 * URI gave other content than the read before it.
 */
let fake: FakeKaiju;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

const PNG = "iVBORw0KGgo=";
const LISTING = JSON.stringify({
  server: "docs",
  resources: [
    {
      server: "docs",
      uri: "docs://a/readme.md",
      name: "readme",
      title: "Readme",
      mimeType: "text/markdown",
      size: 1234,
      annotations: { lastModified: "2026-12-20T10:00:00Z" },
    },
    { server: "docs", uri: "docs://a/big.log", name: "big.log" },
  ],
  nextCursor: "c2",
});
const TRUNCATED = [
  "Warning: truncated output (original token count: 79360)",
  "Total output lines: 4100",
  "",
  "head…296960 chars truncated…tail",
  "",
  "[Full output: /tmp/pi-mcp-abc.txt (read it with offset/limit)]",
].join("\n");

type Content = string | readonly Record<string, unknown>[];

function thread() {
  const t = fake.addThread("Resources");
  let at = fake.addEntry(t, null, { role: "user", content: "Read the docs" });
  const step = (id: string, name: string, args: Record<string, unknown>, content: Content) => {
    at = fake.addEntry(t, at, {
      role: "assistant",
      content: [{ type: "toolCall", id, name, arguments: args }],
    });
    at = fake.addEntry(t, at, {
      role: "toolResult",
      toolCallId: id,
      toolName: name,
      content: typeof content === "string" ? [{ type: "text", text: content }] : content,
      isError: false,
    });
  };
  const readme = { server: "docs", uri: "docs://a/readme.md" };
  step("l1", "list_mcp_resources", { server: "docs" }, LISTING);
  step("r1", "read_mcp_resource", readme, "# Readme v1");
  step("r2", "read_mcp_resource", readme, "# Readme v1");
  step("r3", "read_mcp_resource", readme, "# Readme v2");
  step("r4", "read_mcp_resource", { server: "docs", uri: "docs://a/big.log" }, TRUNCATED);
  step(
    "r5",
    "read_mcp_resource",
    { server: "docs", uri: "docs://a/report.zip" },
    "[Binary resource docs://a/report.zip (application/zip, 1.5MB) saved to /tmp/pi-x.zip]",
  );
  step("r6", "read_mcp_resource", { server: "docs", uri: "docs://a/chart.png" }, [
    { type: "image", mimeType: "image/png", data: PNG },
  ]);
  step("t1", "list_mcp_resource_templates", {}, JSON.stringify({ resourceTemplates: [] }));
  fake.addEntry(t, at, { role: "assistant", content: [{ type: "text", text: "Done." }] });
  return t;
}

const cards = () => screen.getAllByRole("region", { name: /^Tool call/ });
const cardOf = (label: RegExp) =>
  must(cards().find((c) => label.test(c.getAttribute("aria-label") ?? "")));

async function openCard(card: HTMLElement) {
  await userEvent.click(within(card).getByRole("button", { expanded: false }));
  return card;
}

describe("connector resources in the chat (KOBE-1123)", () => {
  it("labels each card with what was read or listed and from which connector", async () => {
    openApp(fake, thread());
    await waitFor(() => expect(cards()).toHaveLength(8), { timeout: 4_000 });
    const labels = cards().map((c) => c.getAttribute("aria-label"));
    expect(labels).toEqual([
      "Tool call list_mcp_resources: Listed resources of docs",
      "Tool call read_mcp_resource: Read Readme from docs",
      "Tool call read_mcp_resource: Read Readme from docs",
      "Tool call read_mcp_resource: Read Readme from docs",
      "Tool call read_mcp_resource: Read big.log from docs",
      "Tool call read_mcp_resource: Read report.zip from docs",
      "Tool call read_mcp_resource: Read chart.png from docs",
      "Tool call list_mcp_resource_templates: Listed resource templates of every connector",
    ]);
    const header = within(must(cards()[1])).getByRole("button", { expanded: false });
    const chip = must(header.querySelector("[data-kaiju-tool-badge]"));
    expect(chip.textContent).toBe("Read");
    expect(header.textContent).toContain("Readme from docs");
    expect(header.textContent).not.toContain("read_mcp_resource");
    expect(header.textContent).toContain("Done");
  });

  it("shows the listed facts and that the whole text reached the model", async () => {
    openApp(fake, thread());
    await waitFor(() => expect(cards()).toHaveLength(8), { timeout: 4_000 });
    const card = await openCard(must(cards()[1]));
    const facts = within(card).getByRole("list", { name: "About this resource" });
    expect(facts.textContent).toContain("docs://a/readme.md");
    expect(facts.textContent).toContain("text/markdown");
    expect(facts.textContent).toContain("1 KB");
    expect(facts.textContent).toContain("Last modified");
    expect(facts.textContent).toContain("All of it (11 B)");
    // The read's output is still there in full.
    expect(within(card).getByText(/# Readme v1/)).toBeTruthy();
  });

  it("notes a re-read that gave other content, not one that gave the same", async () => {
    openApp(fake, thread());
    await waitFor(() => expect(cards()).toHaveLength(8), { timeout: 4_000 });
    const [, first, same, changed] = cards();
    expect(within(must(first)).queryByText(/Changed since/)).toBeNull();
    expect(within(must(same)).queryByText(/Changed since/)).toBeNull();
    const note = within(must(changed)).getByRole("note");
    expect(note.textContent).toMatch(/^Changed since an earlier read in this conversation/);
  });

  it("says Pi cut a long text and where the full copy is", async () => {
    openApp(fake, thread());
    await waitFor(() => expect(cards()).toHaveLength(8), { timeout: 4_000 });
    const card = await openCard(cardOf(/big\.log/));
    const facts = within(card).getByRole("list", { name: "About this resource" });
    expect(facts.textContent).toContain(
      "20 KB of about 310 KB (4100 lines): the start and the end, the middle cut",
    );
    expect(facts.textContent).toContain("/tmp/pi-mcp-abc.txt");
  });

  it("says where a binary was saved, and shows an image's thumbnail", async () => {
    openApp(fake, thread());
    await waitFor(() => expect(cards()).toHaveLength(8), { timeout: 4_000 });
    const zip = await openCard(cardOf(/report\.zip/));
    const facts = within(zip).getByRole("list", { name: "About this resource" });
    expect(facts.textContent).toContain("application/zip");
    expect(facts.textContent).toContain("1.5MB");
    expect(facts.textContent).toContain("Saved in the sandbox as /tmp/pi-x.zip");

    const image = await openCard(cardOf(/chart\.png/));
    const img = within(image).getByRole("img", { name: "Image the model got from chart.png" });
    expect(img.getAttribute("src")).toBe(`data:image/png;base64,${PNG}`);
  });

  it("shows how many resources a listing found and that more are available", async () => {
    openApp(fake, thread());
    await waitFor(() => expect(cards()).toHaveLength(8), { timeout: 4_000 });
    const card = await openCard(must(cards()[0]));
    const facts = within(card).getByRole("list", { name: "About this listing" });
    expect(facts.textContent).toContain("2 resources, more available");
    expect(facts.textContent).toContain("Readme, big.log");
  });
});

describe("what a card does not claim", () => {
  const call: ResourceCall = {
    title: { verb: "Read", object: "x", connector: "docs" },
    args: { server: "docs", uri: "docs://a/x" },
    listed: undefined,
    changed: undefined,
  };
  const facts = () => screen.getByRole("list", { name: "About this resource" }).textContent;

  it("says nothing about how much was sent from a preview, nor after a failed read", () => {
    render(
      <ResourceReadDetails call={call} result="abc…" failed={false} partial images={undefined} />,
    );
    expect(facts()).not.toContain("Sent to the model");
    cleanup();
    render(
      <ResourceReadDetails call={call} result="denied" failed partial={false} images={undefined} />,
    );
    expect(facts()).toContain("docs://a/x");
    expect(facts()).not.toContain("Sent to the model");
  });
});
