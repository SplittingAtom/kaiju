// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "./button";
import {
  EntityPanel,
  useEntityPanel,
  useEntityPanelControls,
  usePanelNotice,
} from "./entity-panel";
import { IconButton, RowActions } from "./icon-button";
import { ListEmpty, ListSection, listTitle } from "./list-heading";
import { useUnsavedChanges } from "./panel-content";
import { must } from "../../../lib/testing/must";

/** KOBE-997 (LP-A): the list-first pattern's shared pieces. */
afterEach(cleanup);

async function noAxeViolations(container: HTMLElement) {
  const result = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

interface Item {
  readonly id: string;
  readonly name: string;
}

function DirtyMarker() {
  useUnsavedChanges(true);
  return <p>Marked dirty</p>;
}

function Demo({
  initial = [{ id: "a", name: "Ada" }],
  onRemove = vi.fn(),
  dirtyHook = false,
  failSave = false,
}: {
  initial?: Item[];
  onRemove?: (item: Item) => void;
  dirtyHook?: boolean;
  /** The save fails: the panel stays open with the draft. */
  failSave?: boolean;
}) {
  const [items, setItems] = useState(initial);
  const panel = useEntityPanel<Item>();
  const [name, setName] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const shown = usePanelNotice(panel.open, notice);
  const view = panel.view;
  return (
    <div data-kaiju-console="">
      <div role="status">{shown}</div>
      <ListSection
        id="people"
        title="People"
        count={items.length}
        addLabel="Add a person"
        onAdd={(opener) => panel.create(opener)}
        addRef={panel.addRef}
      >
        {items.length === 0 ? (
          <ListEmpty
            title="No people yet."
            addLabel="Add a person"
            onAdd={(opener) => panel.create(opener)}
          />
        ) : (
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={(e) => panel.details(item, e.currentTarget)}>
                  {item.name}
                </button>
                <RowActions>
                  <IconButton
                    icon={Trash2Icon}
                    label={`Remove ${item.name}`}
                    variant="danger"
                    onClick={() => {
                      onRemove(item);
                      setItems((all) => all.filter((i) => i.id !== item.id));
                    }}
                  />
                </RowActions>
              </li>
            ))}
          </ul>
        )}
      </ListSection>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        initialFocus={view?.mode === "details" ? "title" : "field"}
        title={
          view?.mode === "create"
            ? "Add a person"
            : view?.mode === "edit"
              ? `Edit ${view.item.name}`
              : (view?.item.name ?? "")
        }
      >
        {view?.mode === "details" ? (
          <>
            <p>About {view.item.name}</p>
            <Button onClick={() => panel.edit(view.item, null)}>Edit</Button>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (failSave) return;
              setItems((all) => [...all, { id: name, name }]);
              setNotice(`Added ${name}.`);
              setName("");
              panel.close();
            }}
          >
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button type="submit">Save</button>
          </form>
        )}
        {dirtyHook && <DirtyMarker />}
      </EntityPanel>
    </div>
  );
}

describe("listTitle", () => {
  it("shows the count once the list has loaded", () => {
    expect(listTitle("Providers", 4)).toBe("Providers (4)");
    expect(listTitle("Providers", null)).toBe("Providers");
  });
});

describe("IconButton", () => {
  it("is named by its label, shows it as a tooltip on keyboard focus, and marks attention", async () => {
    render(<IconButton icon={Trash2Icon} label="Review tools for jira" attention="2 awaiting" />);
    const button = screen.getByRole("button", { name: "Review tools for jira, 2 awaiting" });
    expect(button.querySelector("[data-attention]")).not.toBeNull();
    await userEvent.tab();
    expect(document.activeElement).toBe(button);
    expect(await screen.findByRole("tooltip")).toHaveProperty(
      "textContent",
      expect.stringContaining("Review tools for jira, 2 awaiting"),
    );
  });

  it("stays focusable when disabled but ignores clicks", async () => {
    const onClick = vi.fn();
    render(<IconButton icon={Trash2Icon} label="Remove Ada" disabled onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Remove Ada" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("uses the danger variant for destructive actions", () => {
    render(<IconButton icon={Trash2Icon} label="Remove Ada" variant="danger" />);
    expect(screen.getByRole("button", { name: "Remove Ada" }).dataset.variant).toBe("danger");
  });
});

describe("ListSection, EntityPanel and useEntityPanel", () => {
  it("names the list with its count and opens the create panel from the +, returning focus", async () => {
    const { container } = render(<Demo />);
    expect(screen.getByRole("heading", { name: "People (1)" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "People (1)" })).toBeTruthy();
    const add = screen.getByRole("button", { name: "Add a person" });
    await userEvent.click(add);
    const panel = await screen.findByRole("dialog", { name: "Add a person" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(add);
    expect(panel.isConnected).toBe(false);
    await noAxeViolations(container);
  });

  it("creates an item: submit closes the panel and the count updates", async () => {
    render(<Demo />);
    await userEvent.click(screen.getByRole("button", { name: "Add a person" }));
    const panel = await screen.findByRole("dialog", { name: "Add a person" });
    await userEvent.type(within(panel).getByLabelText("Name"), "Bo");
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("heading", { name: "People (2)" })).toBeTruthy();
  });

  it("asks before closing over unsaved edits, and keeps them on Keep editing", async () => {
    render(<Demo />);
    await userEvent.click(screen.getByRole("button", { name: "Add a person" }));
    const panel = await screen.findByRole("dialog", { name: "Add a person" });
    await userEvent.type(within(panel).getByLabelText("Name"), "Bo");
    await userEvent.keyboard("{Escape}");
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("dialog", { name: "Add a person" })).toBeTruthy();
    expect((within(panel).getByLabelText("Name") as HTMLInputElement).value).toBe("Bo");
    await userEvent.click(within(panel).getByRole("button", { name: "Close" }));
    const again = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    await userEvent.click(within(again).getByRole("button", { name: "Discard and close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("counts useUnsavedChanges inside the panel as unsaved", async () => {
    render(<Demo dirtyHook />);
    await userEvent.click(screen.getByRole("button", { name: "Add a person" }));
    await screen.findByText("Marked dirty");
    await userEvent.keyboard("{Escape}");
    expect(await screen.findByRole("alertdialog", { name: "Discard your changes?" })).toBeTruthy();
  });

  it("opens details from the name, with Edit switching to the form; focus returns to the name", async () => {
    render(<Demo />);
    const name = screen.getByRole("button", { name: "Ada" });
    await userEvent.click(name);
    const panel = await screen.findByRole("dialog", { name: "Ada" });
    await userEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    expect(await screen.findByRole("dialog", { name: "Edit Ada" })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(name);
  });

  it("shows an empty state with a labelled create button; focus falls back to the +", async () => {
    render(<Demo initial={[]} />);
    expect(screen.getByRole("heading", { name: "People (0)" })).toBeTruthy();
    expect(screen.getByText("No people yet.")).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Add a person" });
    expect(buttons).toHaveLength(2);
    await userEvent.click(must(buttons[1]));
    const panel = await screen.findByRole("dialog", { name: "Add a person" });
    await userEvent.type(within(panel).getByLabelText("Name"), "Cy");
    await act(async () => {
      await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The empty state's button is gone: focus goes to the heading's +.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a person" }));
  });
});

describe("KOBE-997 review fixes", () => {
  it("keeps a draft guarded after a failed submit", async () => {
    render(<Demo failSave />);
    await userEvent.click(screen.getByRole("button", { name: "Add a person" }));
    const panel = await screen.findByRole("dialog", { name: "Add a person" });
    await userEvent.type(within(panel).getByLabelText("Name"), "Bo");
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await userEvent.keyboard("{Escape}");
    expect(await screen.findByRole("alertdialog", { name: "Discard your changes?" })).toBeTruthy();
  });

  it("returns focus to the + that was clicked even when focus was elsewhere", async () => {
    render(<Demo />);
    const add = screen.getByRole("button", { name: "Add a person" });
    screen.getByRole("button", { name: "Ada" }).focus();
    fireEvent.click(add);
    await screen.findByRole("dialog", { name: "Add a person" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(add);
  });

  it("focuses the first field of a form panel and the title of a details panel", async () => {
    render(<Demo />);
    await userEvent.click(screen.getByRole("button", { name: "Add a person" }));
    const panel = await screen.findByRole("dialog", { name: "Add a person" });
    await waitFor(() => expect(document.activeElement).toBe(within(panel).getByLabelText("Name")));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Ada" }));
    const details = await screen.findByRole("dialog", { name: "Ada" });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(details).getByRole("heading", { name: "Ada" })),
    );
  });

  it("announces success in the page's live region once the panel has closed", async () => {
    render(<Demo />);
    await userEvent.click(screen.getByRole("button", { name: "Add a person" }));
    const panel = await screen.findByRole("dialog", { name: "Add a person" });
    await userEvent.type(within(panel).getByLabelText("Name"), "Bo");
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
    const status = await screen.findByText("Added Bo.");
    expect(screen.queryByRole("dialog")).toBeNull();
    // Reachable by assistive technology: no aria-hidden ancestor left by the modal.
    expect(status.closest("[aria-hidden=true]")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Added Bo.");
  });

  it("markSaved clears a saved form; requestClose goes through the guard", async () => {
    function Inner() {
      const { markSaved, requestClose } = useEntityPanelControls();
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            markSaved(e.currentTarget);
          }}
        >
          <label>
            Role
            <input defaultValue="" />
          </label>
          <button type="submit">Save role</button>
          <button type="button" onClick={requestClose}>
            Cancel
          </button>
        </form>
      );
    }
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <div data-kaiju-console="">
          <Button onClick={() => setOpen(true)}>Open</Button>
          <EntityPanel open={open} onOpenChange={setOpen} title="Details">
            <Inner />
          </EntityPanel>
        </div>
      );
    }
    render(<Host />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    const panel = await screen.findByRole("dialog", { name: "Details" });
    await userEvent.type(within(panel).getByLabelText("Role"), "x");
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Save role" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
