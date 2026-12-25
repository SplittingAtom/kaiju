// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { composer, openApp, streamed, streaming } from "./testing";

/**
 * KOBE-1117: a run's ending on the answer it left, in assistant-ui's error-state style
 * (`MessagePrimitive.Error` + `ErrorPrimitive`), one describe per decision ES-1..ES-5.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const say = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const ask = (content: string) => ({ role: "user", content });
const RUN = "00000000-0000-4000-8000-0000000000aa";

function threadWithHistory() {
  const t = fake.addThread("Sales");
  const u1 = fake.addEntry(t, null, ask("q1"));
  fake.addEntry(t, u1, say("a1"));
  return t;
}

/** Sends `text`, then Pi saves the prompt and streams part of an answer. */
async function sendWithPartial(t: string, text = "draw a chart", partial = "Here is") {
  const user = userEvent.setup();
  await user.type(await composer(), `${text}{Enter}`);
  await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
  const runId = must(fake.activeRun(t)).run_id;
  await streaming(fake, runId);
  // A run that fails at the start never gets its prompt saved by Pi.
  if (partial) fake.agent.commitPrompt(runId);
  if (partial) {
    fake.agent.delta(runId, "m1", partial);
    expect(await screen.findByText(streamed(partial))).toBeTruthy();
  }
  return { user, runId };
}

const answers = () => [...document.querySelectorAll<HTMLElement>('[data-role="assistant"]')];
const block = (kind: string) =>
  document.querySelector<HTMLElement>(`[data-kaiju-run-error="${kind}"]`);
const lastAnswer = () => must(answers().at(-1));

describe("ES-1: the error shows on the failed answer only", () => {
  it("puts the failure inside the assistant message, with no notice below the conversation", async () => {
    const t = threadWithHistory();
    openApp(fake, t);
    await screen.findByText("a1");
    const { runId } = await sendWithPartial(t);
    fake.agent.fail(runId, "model_error", "The model provider refused the request.");
    await waitFor(() => expect(block("failed")).not.toBeNull());
    const failed = must(block("failed"));
    expect(lastAnswer().contains(failed)).toBe(true);
    expect(failed.textContent).toContain("The run failed: The model provider refused the request.");
    expect(failed.getAttribute("role")).toBe("alert");
    expect(screen.queryByRole("button", { name: "Close notice about the failed run" })).toBeNull();
    // Announced once: the only alert about the failure is the block.
    const alerts = screen
      .queryAllByRole("alert")
      .filter((a) => a.textContent?.includes("The run failed"));
    expect(alerts).toEqual([failed]);
    // The earlier answer carries nothing.
    expect(must(answers()[0]).querySelector("[data-kaiju-run-error]")).toBeNull();
  });

  it("a run that failed before any output gets an empty answer under its prompt to carry it", async () => {
    const t = threadWithHistory();
    openApp(fake, t);
    await screen.findByText("a1");
    const { runId } = await sendWithPartial(t, "draw a chart", "");
    fake.agent.fail(runId, "start_failed", "The sandbox could not start.");
    await waitFor(() => expect(block("failed")).not.toBeNull());
    expect(lastAnswer().contains(must(block("failed")))).toBe(true);
    expect(screen.getAllByText("draw a chart")).toHaveLength(1);
  });

  it("after a reload, a failed run from the markers shows on its answer, quietly (no alert)", async () => {
    const t = threadWithHistory();
    const a1 = must(fake.threads.get(t)?.leaf_entry_id);
    const u2 = fake.addEntry(t, a1, ask("second"));
    fake.addEntry(t, u2, say("half an answer"));
    fake.threadMarkers.set(t, {
      runs: [
        {
          run_id: RUN,
          status: "failed",
          message: "The model took too long to answer.",
          code: "model_timeout",
          model: "smart",
          user_entry_id: u2,
          parent_entry_id: a1,
        },
      ],
      approvals: [],
    });
    openApp(fake, t);
    await screen.findByText("half an answer");
    await waitFor(() => expect(block("failed")).not.toBeNull());
    const failed = must(block("failed"));
    expect(lastAnswer().contains(failed)).toBe(true);
    expect(failed.getAttribute("role")).toBe("group");
    expect(failed.textContent).toContain("The run failed: The model took too long to answer.");
    // No marker row repeats it.
    expect(document.querySelector('[data-kaiju-marker="failed"]')).toBeNull();
  });
});

describe("ES-2: which endings go on the message", () => {
  it("a budget stop shows on the answer in the warning tone", async () => {
    const t = threadWithHistory();
    openApp(fake, t);
    await screen.findByText("a1");
    const { runId } = await sendWithPartial(t);
    fake.agent.budgetStop(runId);
    await waitFor(() => expect(block("budget")).not.toBeNull());
    const stopped = must(block("budget"));
    expect(lastAnswer().contains(stopped)).toBe(true);
    expect(stopped.textContent).toContain(
      "The run stopped after its last step: The run stopped because your budget is used up.",
    );
    expect(screen.queryByRole("button", { name: "Close notice about the stopped run" })).toBeNull();
  });

  it("Stop leaves a quiet Stopped receipt on the answer, not an alert", async () => {
    const t = threadWithHistory();
    openApp(fake, t);
    await screen.findByText("a1");
    const { user, runId } = await sendWithPartial(t);
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(fake.run(runId).status).toBe("cancelled"));
    await waitFor(() => expect(block("stopped")).not.toBeNull());
    const receipt = must(block("stopped"));
    expect(lastAnswer().contains(receipt)).toBe(true);
    expect(receipt.textContent).toBe("Stopped.");
    expect(receipt.getAttribute("role")).toBeNull();
  });

  it("a lost sandbox is no message error: the steering panel keeps its Retry", async () => {
    const t = threadWithHistory();
    openApp(fake, t);
    await screen.findByText("a1");
    const { runId } = await sendWithPartial(t);
    fake.agent.loseSandbox(runId);
    expect(await screen.findByRole("button", { name: "Retry from last entry" })).toBeTruthy();
    expect(document.querySelector("[data-kaiju-run-error]")).toBeNull();
  });
});

describe("ES-3: Retry inside the error block", () => {
  it("re-runs the prompt as a new version from its parent; the failed version stays", async () => {
    const t = threadWithHistory();
    openApp(fake, t);
    await screen.findByText("a1");
    const { user, runId } = await sendWithPartial(t);
    const parent = fake.run(runId).parent_entry_id;
    fake.agent.fail(runId, "model_error", "The model provider refused the request.");
    await waitFor(() => expect(block("failed")).not.toBeNull());
    const retry = within(must(block("failed"))).getByRole("button", { name: "Retry" });
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
    await user.click(retry);
    await waitFor(() => {
      const again = fake.activeRun(t);
      expect(again && again.run_id !== runId).toBe(true);
    });
    const again = must(fake.activeRun(t));
    expect(again.input).toBe("draw a chart");
    expect(again.parent_entry_id).toBe(parent);
    expect(fake.run(runId).status).toBe("failed");
  });

  it("no Retry on Stopped", async () => {
    const t = threadWithHistory();
    openApp(fake, t);
    await screen.findByText("a1");
    const { user, runId } = await sendWithPartial(t);
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(fake.run(runId).status).toBe("cancelled"));
    await waitFor(() => expect(block("stopped")).not.toBeNull());
    expect(within(lastAnswer()).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("a reader of a shared thread sees the block without Retry", async () => {
    const t = threadWithHistory();
    const a1 = must(fake.threads.get(t)?.leaf_entry_id);
    const u2 = fake.addEntry(t, a1, ask("second"));
    fake.addEntry(t, u2, say("half an answer"));
    Object.assign(must(fake.threads.get(t)), {
      read_only: true,
      visibility: "team",
      owner_name: "Ann",
    });
    fake.threadMarkers.set(t, {
      runs: [
        {
          run_id: RUN,
          status: "failed",
          message: "The model took too long to answer.",
          user_entry_id: u2,
          parent_entry_id: a1,
        },
      ],
      approvals: [],
    });
    openApp(fake, t);
    await screen.findByText("half an answer");
    await waitFor(() => expect(block("failed")).not.toBeNull());
    expect(within(must(block("failed"))).queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

describe("ES-4: the partial answer stays, marked incomplete", () => {
  it("keeps the streamed text and tool card above the error", async () => {
    const t = threadWithHistory();
    openApp(fake, t);
    await screen.findByText("a1");
    const { runId } = await sendWithPartial(t);
    fake.agent.toolCall(runId, "tc-1", "bash", { command: "ls" }, "m1");
    fake.agent.fail(runId, "model_error", "The model provider refused the request.");
    await waitFor(() => expect(block("failed")).not.toBeNull());
    const answer = lastAnswer();
    expect(answer.textContent).toContain("Here is");
    expect(within(answer).getByRole("region", { name: "Tool call bash" })).toBeTruthy();
    expect(answer.dataset.kaijuIncomplete).toBe("true");
    expect(
      within(answer).getByRole("heading", { name: "The agent said (incomplete)" }),
    ).toBeTruthy();
    // The error comes after the partial answer.
    const text = must(within(answer).getByText(/Here is/));
    expect(
      text.compareDocumentPosition(must(block("failed"))) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("ES-5: plain sentences and a Details toggle", () => {
  function failedHistory(extra: Record<string, unknown>) {
    const t = threadWithHistory();
    const a1 = must(fake.threads.get(t)?.leaf_entry_id);
    const u2 = fake.addEntry(t, a1, ask("second"));
    fake.addEntry(t, u2, say("half an answer"));
    fake.threadMarkers.set(t, {
      runs: [
        {
          run_id: RUN,
          status: "failed",
          message: "The model took too long to answer.",
          user_entry_id: u2,
          parent_entry_id: a1,
          ...extra,
        },
      ],
      approvals: [],
    });
    return t;
  }

  it("Details shows the error code, the model and the run id as the reference", async () => {
    openApp(fake, failedHistory({ code: "model_timeout", model: "smart" }));
    await waitFor(() => expect(block("failed")).not.toBeNull());
    const failed = must(block("failed"));
    expect(within(failed).queryByRole("term")).toBeNull();
    const toggle = within(failed).getByRole("button", { name: "Details" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.setup().click(toggle);
    const details = within(failed).getByLabelText("Error details");
    expect(
      [...details.querySelectorAll("dt")].map((dt) => [
        dt.textContent,
        dt.nextSibling?.textContent,
      ]),
    ).toEqual([
      ["Error code", "model_timeout"],
      ["Model", "smart"],
      ["Reference", RUN],
    ]);
    expect(within(failed).getByRole("button", { name: "Hide details" })).toBeTruthy();
  });

  it("never renders stack traces, provider bodies or hostnames, whatever the wire carries", async () => {
    openApp(
      fake,
      failedHistory({
        code: "Error: boom\n    at handler (/srv/app/server.js:10:5)",
        model: 'https://llm.internal.example:8443/v1 {"error":"provider body"}',
      }),
    );
    await waitFor(() => expect(block("failed")).not.toBeNull());
    const failed = must(block("failed"));
    await userEvent.setup().click(within(failed).getByRole("button", { name: "Details" }));
    const text = failed.textContent ?? "";
    for (const leak of ["server.js", "at handler", "llm.internal", "provider body", "8443"]) {
      expect(text).not.toContain(leak);
    }
    expect([...failed.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual(["Reference"]);
  });
});
