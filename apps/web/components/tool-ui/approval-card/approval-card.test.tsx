// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ShieldAlertIcon } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalCard } from ".";
import { safeParseSerializableApprovalCard } from "./schema";

afterEach(cleanup);

describe("vendored tool-ui ApprovalCard (KOBE-1116)", () => {
  it("renders title, description, metadata and the two upstream buttons", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ApprovalCard
        id="a"
        title="Delete file"
        description="It cannot be undone."
        iconComponent={ShieldAlertIcon}
        metadata={[{ key: "Path", value: "/tmp/x" }]}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    const card = screen.getByRole("group", { name: "Delete file" });
    expect(card.getAttribute("aria-describedby")).toBe("a-description");
    expect(screen.getByText("Path").nextSibling?.textContent).toBe("/tmp/x");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Approve" }));
    await user.click(screen.getByRole("button", { name: "Deny" }));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("shows a value's newline as a line break (Kaiju change, KOBE-1151)", () => {
    render(
      <ApprovalCard id="a" title="T" metadata={[{ key: "content", value: "# Shot\nbody" }]} />,
    );
    const value = screen.getByText("content").nextElementSibling as HTMLElement;
    expect(value.textContent).toBe("# Shot\nbody");
    expect(value.className).toMatch(/whitespace-pre-wrap/);
    expect(value.className).not.toMatch(/\btruncate\b/);
  });

  it("never denies on Escape (Kaiju change: a signed decision is never a stray key)", () => {
    const onCancel = vi.fn();
    render(<ApprovalCard id="a" title="T" onCancel={onCancel} />);
    fireEvent.keyDown(screen.getByRole("group", { name: "T" }), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("marks the destructive variant on the card and its confirm button", () => {
    render(<ApprovalCard id="a" title="T" variant="destructive" />);
    expect(screen.getByRole("group", { name: "T" }).dataset.variant).toBe("destructive");
    expect(screen.getByRole("button", { name: "Approve" }).dataset.variant).toBe("destructive");
  });

  it("Kaiju slots replace the actions and add body and footer", () => {
    render(
      <ApprovalCard id="a" title="T" actions={<button type="button">Mine</button>} footer="F">
        <p>Body</p>
      </ApprovalCard>,
    );
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Mine" })).toBeTruthy();
    expect(screen.getByText("Body")).toBeTruthy();
    expect(screen.getByText("F")).toBeTruthy();
  });

  it.each([
    ["approved", "Approved"],
    ["denied", "Denied"],
    ["expired", "Expired"],
  ] as const)("a %s choice is a one-line receipt", (choice, label) => {
    render(<ApprovalCard id="a" title="share_file" choice={choice} />);
    const receipt = screen.getByRole("group", { name: `${label}: share_file` });
    expect(receipt.dataset.receipt).toBe("true");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the receipt's Show details opens and closes its details, with tags", async () => {
    render(
      <ApprovalCard
        id="a"
        title="share_file"
        choice="approved"
        receiptLabel="Allowed"
        receiptTags={["remembered"]}
        receiptDetails={<p>Why</p>}
      />,
    );
    const user = userEvent.setup();
    const toggle = screen.getByRole("button", { name: "Show details" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("group", { name: "Allowed: share_file" }).textContent).toContain(
      "remembered",
    );
    expect(screen.queryByText("Why")).toBeNull();
    await user.click(toggle);
    expect(screen.getByText("Why")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Hide details" }));
    expect(screen.queryByText("Why")).toBeNull();
  });

  it("keeps the upstream serializable schema, with expired added", () => {
    expect(safeParseSerializableApprovalCard({ id: "a", title: "T", choice: "expired" })).toEqual({
      id: "a",
      title: "T",
      choice: "expired",
    });
    expect(safeParseSerializableApprovalCard({ id: "a" })).toBeNull();
  });
});
