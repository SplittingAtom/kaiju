// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import { must } from "../../lib/testing/must";
import type { UploadOutcome, UploadTransport } from "../../lib/chat/uploads";
import {
  CONTEXT_STARTERS_FINDING,
  CONTEXT_STARTERS_HEADING,
  CONTEXT_STARTERS_HIDE,
  CONTEXT_STARTERS_UPDATED,
} from "./context-starter-chips";
import { SMART_STARTERS_HEADING, SMART_STARTERS_HINT } from "./smart-starter-chips";
import { composer, openApp } from "./testing";

/**
 * KOBE-1002 (spec smart-starters §7.4, CS-5, CS-9): a file in a new conversation's composer gives
 * template chips, then model chips in their place (announced once); they replace the agent's
 * starters and the Smart Starter chips and go when the last file goes; a chip fills the composer
 * and never sends; the member can hide them; nothing is asked on an existing thread, while the
 * feature is off or hidden; each split pane has its own.
 */
let fake: FakeKaiju;
let n: number;
const WAIT = { timeout: 10_000 };

const transport: UploadTransport = ({ file }) =>
  Promise.resolve<UploadOutcome>({
    ok: true,
    file: {
      fileId: `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}`,
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
    },
  });

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  n = 0;
  fake = new FakeKaiju();
  fake.contextStarterMember = { hidden: false, active: true };
  fake.runnableAgents.push({
    id: "00000000-0000-4000-8000-0000000000aa",
    scope: "gallery",
    galleryKey: "kaiju",
    default: true,
    name: "Kaiju",
    model: null,
    starters: ["Summarise my workspace"],
  });
  fake.smartStarterChips = [
    {
      id: "00000000-0000-4000-8000-000000000101",
      kind: "request",
      label: "Summarise last week's sales",
      prompt: "Summarise last week's sales by region.",
    },
  ];
  fake.contextStartersAnswer = (body) =>
    body["stage"] === "model"
      ? [
          200,
          {
            source: "model",
            chips: [
              { label: "Chart revenue by month", prompt: "Chart revenue by month from q3.csv." },
              { label: "Flag odd values", prompt: "Flag odd values in q3.csv." },
            ],
          },
        ]
      : [
          200,
          {
            source: "template",
            chips: [
              { label: "Summarise q3.csv", prompt: "Summarise `q3.csv` and flag odd values." },
            ],
          },
        ];
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const csv = () => new File(["a,b\n1,2"], "q3.csv", { type: "text/csv" });
const region = () => screen.queryByRole("region", { name: CONTEXT_STARTERS_HEADING });
const nightly = () => screen.queryByRole("region", { name: SMART_STARTERS_HEADING });
const agentStarters = () => screen.queryByRole("group", { name: "Conversation starters" });
const asked = (stage?: string) =>
  fake.requests.filter(
    (r) =>
      r.method === "POST" &&
      r.path === "/v1/context-starters" &&
      (stage === undefined || (r.body as { stage?: string } | undefined)?.stage === stage),
  );
const sentMessages = () =>
  fake.requests.filter(
    (r) => r.method === "POST" && /\/v1\/threads\/[^/]+\/messages$/.test(r.path),
  );

async function attach(scope: HTMLElement | Document = document) {
  const input = within(scope as HTMLElement).getByLabelText("Choose files to attach");
  await userEvent.setup().upload(input as HTMLInputElement, csv());
}

async function chipLabels(): Promise<string[]> {
  const r = await waitFor(() => {
    const found = region();
    expect(found).not.toBeNull();
    return found as HTMLElement;
  }, WAIT);
  return within(within(r).getByRole("list", { name: CONTEXT_STARTERS_HEADING }))
    .getAllByRole("button")
    .map((b) => b.textContent ?? "");
}

describe("Suggestions for your attachments (ac-1, ac-4)", { timeout: 30_000 }, () => {
  it("template chips, then model chips in their place, replacing the other starters", async () => {
    openApp(fake, undefined, transport);
    await composer();
    await waitFor(() => expect(nightly()).not.toBeNull(), WAIT);
    expect(agentStarters()).not.toBeNull();

    await attach();
    await waitFor(async () => expect(await chipLabels()).toEqual(["Summarise q3.csv"]), WAIT);
    // The live region is there from the start and says the first chips (review M2).
    const status = within(must(region())).getByRole("status");
    expect(status.textContent).toBe("1 suggestion for your attachments");
    expect(asked("template")[0]?.body).toEqual({
      agentId: "00000000-0000-4000-8000-0000000000aa",
      artifacts: [{ kind: "upload", fileId: "00000000-0000-4000-8000-000000000001" }],
      stage: "template",
    });
    // CS-5: the agent's starters and the Smart Starter chips step aside.
    expect(nightly()).toBeNull();
    expect(agentStarters()).toBeNull();

    await waitFor(
      async () => expect(await chipLabels()).toEqual(["Chart revenue by month", "Flag odd values"]),
      WAIT,
    );
    expect(asked("model")).toHaveLength(1);
    // The same live region, new content: announced once.
    expect(within(must(region())).getByRole("status")).toBe(status);
    expect(status.textContent).toBe(CONTEXT_STARTERS_UPDATED);
    expect(sentMessages()).toEqual([]);

    // Removing the last file brings the other starters back at once.
    fireEvent.click(screen.getByRole("button", { name: "Remove q3.csv" }));
    await waitFor(() => expect(region()).toBeNull());
    await waitFor(() => expect(nightly()).not.toBeNull());
    expect(agentStarters()).not.toBeNull();
  });

  it("a chip fills the composer, takes the focus, sends nothing; it comes back when emptied", async () => {
    openApp(fake, undefined, transport);
    const input = await composer();
    await attach();
    const chip = await screen.findByRole("button", { name: "Chart revenue by month" }, WAIT);
    expect(document.getElementById(chip.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      SMART_STARTERS_HINT,
    );
    chip.focus();
    await userEvent.setup().keyboard("{Enter}");
    await waitFor(() => expect(input.value).toBe("Chart revenue by month from q3.csv."));
    await waitFor(() => expect(document.activeElement).toBe(input));
    await waitFor(() => expect(region()).toBeNull());
    expect(sentMessages()).toEqual([]);
    await userEvent.setup().clear(input);
    await waitFor(() => expect(region()).not.toBeNull(), WAIT);
  });

  it("each model update is new content in the live region, set after set", async () => {
    openApp(fake, undefined, transport);
    await composer();
    await attach();
    await screen.findByRole("button", { name: "Chart revenue by month" }, WAIT);
    const first = within(must(region())).getByRole("status").firstElementChild;
    expect(first?.textContent).toBe(CONTEXT_STARTERS_UPDATED);
    await attach();
    await waitFor(() => {
      const now = within(must(region())).getByRole("status").firstElementChild;
      expect(now?.textContent).toBe(CONTEXT_STARTERS_UPDATED);
      expect(now).not.toBe(first);
    }, WAIT);
  });

  it("shows Finding suggestions while no chip has come yet, not an empty row", async () => {
    fake.contextStartersAnswer = (body) =>
      body["stage"] === "model"
        ? [404, { code: "unknown_artifact", message: "Gone." }]
        : [404, { code: "unknown_artifact", message: "Gone." }];
    openApp(fake, undefined, transport);
    await composer();
    await attach();
    const r = await waitFor(() => must(region()), WAIT);
    expect(within(r).getByText(CONTEXT_STARTERS_FINDING)).toBeTruthy();
    expect(nightly()).toBeNull();
    // Nothing came: the usual starters come back.
    await waitFor(() => expect(region()).toBeNull(), WAIT);
    await waitFor(() => expect(nightly()).not.toBeNull(), WAIT);
  });

  it("an empty or failed model stage keeps the template chips", async () => {
    const template = fake.contextStartersAnswer;
    fake.contextStartersAnswer = (body) =>
      body["stage"] === "model"
        ? [503, { code: "unavailable", message: "Down." }]
        : must(template)(body);
    openApp(fake, undefined, transport);
    await composer();
    await attach();
    await waitFor(async () => expect(await chipLabels()).toEqual(["Summarise q3.csv"]), WAIT);
    await waitFor(() => expect(asked("model")).toHaveLength(1), WAIT);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(await chipLabels()).toEqual(["Summarise q3.csv"]);
    expect(screen.queryByText(CONTEXT_STARTERS_UPDATED)).toBeNull();
  });

  it("has no axe violations", async () => {
    const { container } = openApp(fake, undefined, transport);
    await composer();
    await attach();
    await screen.findByRole("button", { name: "Chart revenue by month" }, WAIT);
    const found = await axe.run(must(region()), {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    expect(container).toBeTruthy();
  });
});

describe("when nothing is asked (CS-9, ac-6)", { timeout: 30_000 }, () => {
  it("an existing conversation asks nothing", async () => {
    const thread = fake.addThread("Work");
    fake.addEntry(thread, null, { role: "user", content: "hello" });
    openApp(fake, thread, transport);
    await composer();
    await screen.findByText("hello", undefined, WAIT);
    await attach();
    await screen.findByText("Ready", undefined, WAIT);
    await act(() => new Promise((r) => setTimeout(r, 700)));
    expect(asked()).toEqual([]);
    expect(region()).toBeNull();
  });

  it("off in the Workspace or on the Site: nothing asked, the other starters stay", async () => {
    fake.contextStarterMember = { hidden: false, active: false };
    openApp(fake, undefined, transport);
    await composer();
    await attach();
    await screen.findByText("Ready", undefined, WAIT);
    await act(() => new Promise((r) => setTimeout(r, 700)));
    expect(asked()).toEqual([]);
    expect(region()).toBeNull();
  });

  it("hidden by the member: nothing asked", async () => {
    fake.contextStarterMember = { hidden: true, active: true };
    openApp(fake, undefined, transport);
    await composer();
    await attach();
    await screen.findByText("Ready", undefined, WAIT);
    await act(() => new Promise((r) => setTimeout(r, 700)));
    expect(asked()).toEqual([]);
  });

  it("403 disabled from the server stops the asking and restores the other starters", async () => {
    fake.contextStartersAnswer = () => [403, { code: "disabled", message: "Off." }];
    openApp(fake, undefined, transport);
    await composer();
    await attach();
    await waitFor(() => expect(asked()).toHaveLength(1), WAIT);
    await act(() => new Promise((r) => setTimeout(r, 700)));
    expect(asked()).toHaveLength(1);
    expect(region()).toBeNull();
    await waitFor(() => expect(nightly()).not.toBeNull(), WAIT);
  });
});

describe("Hide suggestions (ac-6)", { timeout: 30_000 }, () => {
  it("saves the member's hide, takes the chips away and moves the focus to the composer", async () => {
    openApp(fake, undefined, transport);
    const input = await composer();
    await attach();
    await screen.findByRole("button", { name: "Summarise q3.csv" }, WAIT);
    await userEvent.setup().click(screen.getByRole("button", { name: CONTEXT_STARTERS_HIDE }));
    await waitFor(() => expect(region()).toBeNull());
    expect(fake.contextStarterMember.hidden).toBe(true);
    const put = fake.requests.find(
      (r) => r.method === "PUT" && r.path === "/v1/team/context-starters/hide",
    );
    expect(put?.body).toEqual({ hidden: true });
    await waitFor(() => expect(document.activeElement).toBe(input));
    await waitFor(() => expect(nightly()).not.toBeNull(), WAIT);
  });
});

describe("split panes: each its own (SC-A)", { timeout: 30_000 }, () => {
  it("a file in the second pane's new conversation gives chips there only", async () => {
    const a = fake.addThread("Quarterly report");
    fake.addEntry(a, null, { role: "user", content: "hello from the report" });
    const b = fake.addThread("Quick question");
    fake.addEntry(b, null, { role: "user", content: "hello from the question" });
    openApp(fake, undefined, transport, `?thread=${a}&thread2=${b}`);
    const pane = (which: string) =>
      must(document.querySelector<HTMLElement>(`[data-kaiju-pane="${which}"]`));
    await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
    const paneInput = () =>
      waitFor(() => {
        const input = within(pane("secondary")).getByLabelText("Message") as HTMLTextAreaElement;
        expect(input.disabled).toBe(false);
        return input;
      }, WAIT);
    fireEvent.pointerDown(await paneInput());
    await waitFor(() =>
      expect(pane("secondary").hasAttribute("data-kaiju-pane-focused")).toBe(true),
    );
    fireEvent.keyDown(document.body, {
      key: "O",
      code: "KeyO",
      shiftKey: true,
      ...(isMacPlatform() ? { metaKey: true } : { ctrlKey: true }),
    });
    await waitFor(
      () => expect(within(pane("secondary")).queryByText("hello from the question")).toBeNull(),
      WAIT,
    );
    await paneInput();
    await attach(pane("secondary"));
    await within(pane("secondary")).findByRole("button", { name: "Summarise q3.csv" }, WAIT);
    expect(
      within(pane("primary")).queryByRole("region", { name: CONTEXT_STARTERS_HEADING }),
    ).toBeNull();
  });
});
