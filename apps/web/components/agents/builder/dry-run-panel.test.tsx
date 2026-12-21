// @vitest-environment happy-dom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubApi } from "../../admin/testing";
import { DryRunPanel, toolNames } from "./dry-run-panel";

/** KOBE-1039 (agent builder 5.8, AB-6): the Test section's dry run. Nothing runs. */
const TEAM = "00000000-0000-4000-8000-000000000001";
const AGENT = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";

afterEach(() => vi.unstubAllGlobals());

describe("DryRunPanel (KOBE-1039)", () => {
  it("sends the request and the tools asked about, and lists each tool's outcome", async () => {
    const calls = stubApi({
      [`POST /v1/agents/${AGENT}/dry-run`]: [
        200,
        {
          agent_id: AGENT,
          rev: 4,
          model: "smart",
          approval_mode: "ask-on-write",
          calls: [
            { tool: "read", outcome: "allowed", reason: "read only reads data.", from: "model" },
            { tool: "write", outcome: "would_ask", reason: "Asks first.", from: "model" },
            {
              tool: "bash",
              outcome: "refused",
              reason: "Refused: in Denied tools.",
              from: "asked",
            },
          ],
          note: "Nothing ran.",
        },
      ],
    });
    const user = userEvent.setup();
    render(<DryRunPanel teamId={TEAM} agentId={AGENT} dirty={false} />);
    const button = screen.getByRole("button", { name: "Dry run" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("Sample request"), "Tidy my notes");
    await user.type(screen.getByLabelText(/What if it called/), "bash, bash write");
    await user.click(button);
    const out = await screen.findByRole("status");
    expect(within(out).getByText(/Revision 4 on smart/)).toBeTruthy();
    expect(out.textContent).toContain("read: Allowed");
    expect(out.textContent).toContain("write: Would ask");
    expect(out.textContent).toContain(
      "bash: Refused. Refused: in Denied tools. (you asked about it)",
    );
    expect(JSON.parse(String(calls[0]?.body))).toEqual({
      request: "Tidy my notes",
      tools: ["bash", "write"],
    });
  });

  it("shows the server's refusal (no model, rate limit)", async () => {
    stubApi({
      [`POST /v1/agents/${AGENT}/dry-run`]: [
        429,
        { code: "rate_limited", message: "Too many dry runs; wait a few minutes." },
      ],
    });
    const user = userEvent.setup();
    render(<DryRunPanel teamId={TEAM} agentId={AGENT} dirty />);
    expect(screen.getByText(/as last saved/)).toBeTruthy();
    await user.type(screen.getByLabelText("Sample request"), "Hi");
    await user.click(screen.getByRole("button", { name: "Dry run" }));
    expect(await screen.findByText("Too many dry runs; wait a few minutes.")).toBeTruthy();
  });

  it("splits tool names on commas and spaces, once each, at most 20", () => {
    expect(toolNames(" a, b  c,,a ")).toEqual(["a", "b", "c"]);
    expect(toolNames(Array.from({ length: 30 }, (_, i) => `t${i}`).join(","))).toHaveLength(20);
  });
});
