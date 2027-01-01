// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KaijuEventPayload, SharedFileComparison } from "@kaiju/protocol";
import { ApprovalCard } from "./approval-card";

vi.mock("../files/code-editor", () => ({
  default: (p: { value: string; original?: string; label: string; readOnly?: boolean }) => (
    <div aria-label={p.label} data-read-only={String(p.readOnly)}>
      {`${p.original ?? ""} => ${p.value}`}
    </div>
  ),
}));

/** KOBE-1211 (AP1): the card of `save_shared_files` and `delete_shared_files`. */
afterEach(() => cleanup());

const ID = "11111111-1111-4111-8111-111111111111";
const SHA = "a".repeat(64);
const place = { kind: "folder", id: ID, slug: "research", name: "Research" };
const saved = (path: string, base: string | null = SHA) => ({
  path,
  from: `drafts/${path}`,
  sha256: "b".repeat(64),
  size_bytes: 1536,
  executable: false,
  base_sha256: base,
});
const save = (...files: unknown[]) => ({ place, base_seq: 2, message: "Update the plan", files });

const requested = (tool: string, input: Record<string, unknown>, risk = "write") =>
  ({
    approval_id: ID,
    tool_call_id: "c1",
    tool,
    risk,
    input,
    reasons: [],
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  }) as unknown as KaijuEventPayload<"approval.requested">;

function show(
  request: KaijuEventPayload<"approval.requested">,
  comparison: SharedFileComparison | "fails" = {
    path: "plan.md",
    before: { status: "text", text: "old" },
    after: { status: "text", text: "new" },
  },
  readOnly = false,
) {
  const compareApprovalFile = vi.fn(() =>
    Promise.resolve(
      comparison === "fails"
        ? { ok: false as const, error: { status: 500, code: "x", message: "x" } }
        : { ok: true as const, data: comparison },
    ),
  );
  const api = { decideApproval: vi.fn(), getApproval: vi.fn(), compareApprovalFile };
  const view = render(
    <ApprovalCard
      requested={request}
      resolved={undefined}
      api={api as never}
      readOnly={readOnly}
    />,
  );
  return { ...view, compareApprovalFile };
}

describe("shared files approval card (KOBE-1211)", () => {
  it("names the folder, the message and the file, and compares a single file at once", async () => {
    const { compareApprovalFile, container } = show(
      requested("save_shared_files", save(saved("plan.md"))),
    );
    const change = container.querySelector("[data-kaiju-shared-files]");
    expect(change?.textContent).toContain("Save 1 file to the shared folder Research.");
    expect(change?.textContent).toContain("Message: Update the plan");
    const table = screen.getByRole("table", { name: "Files in this change" });
    expect(
      within(table).getByRole("row", { name: "plan.md Replace, 1.5 KB, from drafts/plan.md" }),
    ).toBeTruthy();
    const diff = await screen.findByLabelText("Changes to plan.md", { selector: "div" });
    expect(diff.textContent).toBe("old => new");
    expect(diff.dataset.readOnly).toBe("true");
    expect(compareApprovalFile).toHaveBeenCalledExactlyOnceWith(ID, 0);
  });

  it("loads one of several files only when asked", async () => {
    const { compareApprovalFile } = show(
      requested("save_shared_files", save(saved("plan.md"), saved("new.md", null))),
      { path: "new.md", before: { status: "none" }, after: { status: "text", text: "hi" } },
    );
    expect(screen.getByRole("row", { name: /new\.md New file/ })).toBeTruthy();
    expect(compareApprovalFile).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Compare new.md" }));
    expect(compareApprovalFile).toHaveBeenCalledExactlyOnceWith(ID, 1);
    expect(await screen.findByText("This file is new.")).toBeTruthy();
  });

  it("says what is deleted and moved, and looks destructive", async () => {
    const files = [
      { path: "old.md", base_sha256: SHA, move_to: null },
      { path: "a.md", base_sha256: SHA, move_to: "b/a.md" },
    ];
    const { container } = show(requested("delete_shared_files", save(...files), "destructive"));
    expect(container.textContent).toContain("Delete 1 file and move 1 file in the shared folder");
    expect(screen.getByRole("row", { name: /a\.md Move to b\/a\.md/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /remember/i })).toBeNull();
  });

  it("warns when the file is no longer the one the approval names", async () => {
    show(requested("save_shared_files", save(saved("plan.md"))), {
      path: "plan.md",
      before: { status: "text", text: "old" },
      after: { status: "changed" },
    });
    expect(await screen.findByText(/Approving saves nothing/)).toBeTruthy();
  });

  it("shows hidden characters of names and contents", async () => {
    const input = save(saved("a\u200db.md"));
    const { container } = show(requested("save_shared_files", input), {
      path: "a\u200db.md",
      before: { status: "none" },
      after: { status: "text", text: "x\u200by" },
    });
    expect(await screen.findByText(/x\\u200by/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/[\u200b\u200d]/);
  });

  it("shows selectors and fillers in names, contents and the exact input (KOBE-1211)", async () => {
    const hidden = "hi\ufe00\u{e0100}\u3164there";
    const { container } = show(requested("save_shared_files", save(saved("plan\u3164.md"))), {
      path: "plan\u3164.md",
      before: { status: "none" },
      after: { status: "text", text: hidden },
    });
    expect(await screen.findByText(/hi\\ufe00\\u\{e0100\}\\u3164there/)).toBeTruthy();
    const table = screen.getByRole("table", { name: "Files in this change" });
    expect(table.textContent).toContain("plan\\u3164.md");
    expect(screen.getByLabelText("Input to approve").textContent).toContain("plan\\u3164.md");
    expect(container.textContent).not.toMatch(/[\ufe00\u3164]|\u{e0100}/u);
  });

  it("names where a file comes from, and says when it is executable", () => {
    const script = { ...saved("run.sh"), from: "private/x\u3164.sh", executable: true };
    show(requested("save_shared_files", save(script, saved("plan.md"))));
    expect(
      screen.getByRole("row", {
        name: /run\.sh Replace, 1\.5 KB, executable, from private\/x\\u3164\.sh/,
      }),
    ).toBeTruthy();
    expect(screen.getByRole("row", { name: /plan\.md/ }).textContent).not.toContain("executable");
  });

  it("offers another try when the comparison can't be loaded", async () => {
    const { compareApprovalFile } = show(
      requested("save_shared_files", save(saved("plan.md"))),
      "fails",
    );
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(compareApprovalFile).toHaveBeenCalledTimes(2);
  });

  it("asks for no contents for someone who only reads the conversation", () => {
    const { compareApprovalFile } = show(
      requested("save_shared_files", save(saved("plan.md"))),
      undefined,
      true,
    );
    expect(screen.getByRole("table", { name: "Files in this change" })).toBeTruthy();
    expect(compareApprovalFile).not.toHaveBeenCalled();
  });

  it("falls back to the plain card for an input it doesn't know", () => {
    const { container } = show(requested("save_shared_files", { place: "x" }));
    expect(container.querySelector("[data-kaiju-shared-files]")).toBeNull();
    expect(container.textContent).toContain('"place"');
  });
});

describe("remembering a save (KOBE-1212)", () => {
  const options = (over: Record<string, unknown> = {}) => ({
    approvalId: ID,
    runId: ID,
    canRemember: true,
    reason: null,
    choices: [
      { scope: "thread", label: "this conversation", expiresAt: null },
      { scope: "today", label: "until end of today", expiresAt: null },
      { scope: "month", label: "for 30 days", expiresAt: null },
      { scope: "forever", label: "until revoked", expiresAt: null },
    ],
    timeZone: "UTC",
    exact: null,
    exactOnly: false,
    covers: { kind: "folder", id: ID, name: "Research\u200b" },
    approveAll: null,
    approveAllReason: null,
    ...over,
  });
  const card = (over?: Record<string, unknown>) => {
    const api = {
      decideApproval: vi.fn(() => Promise.resolve({ ok: true as const, data: {} })),
      getApproval: vi.fn(),
      compareApprovalFile: vi.fn(() => new Promise(() => undefined)),
      rememberOptions: vi.fn(() => Promise.resolve({ ok: true as const, data: options(over) })),
    };
    render(
      <ApprovalCard
        requested={requested("save_shared_files", save(saved("plan.md")))}
        resolved={undefined}
        api={api as never}
      />,
    );
    return api;
  };

  it("names the one folder it covers and says what is given up", async () => {
    const api = card();
    await userEvent.click(await screen.findByRole("button", { name: "More ways to allow" }));
    const menu = await screen.findByRole("menu");
    const note = document.getElementById(menu.getAttribute("aria-describedby") ?? "");
    expect(note?.textContent).toMatch(
      /shared folder Research\\u200b without asking you, in runs that a message of yours starts/,
    );
    expect(note?.textContent).toMatch(/still asks for any other place, in Ask for every tool/);
    expect(note?.textContent).toMatch(/give up seeing each change first/);
    expect(within(menu).queryByText(/Only this/)).toBeNull();
    await userEvent.click(within(menu).getByRole("menuitem", { name: /Always allow/ }));
    expect(api.decideApproval).toHaveBeenCalledWith(ID, {
      decision: "allow",
      remember: { toolGlob: "save_shared_files", scope: "forever" },
    });
  });

  it("offers nothing where it would be asked again anyway, and says why", async () => {
    card({ canRemember: false, choices: [], reason: "A rule asks for this every time." });
    expect(await screen.findByText("A rule asks for this every time.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More ways to allow" })).toBeNull();
  });
});
