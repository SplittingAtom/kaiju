// @vitest-environment happy-dom
/**
 * What a new conversation is created with (KOBE-1209, AT2, AT9): what its member saw in that pane
 * when they sent it, also with two panes, a slow or refused creation, and other people's marks.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestAgentWithChat } from "../../lib/agents/agent-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { chatRequests, openApp } from "../chat/testing";

let fake: FakeKaiju;
let brand: string;
let legal: string;
const WAIT = { timeout: 10_000 };
type Which = "primary" | "secondary";

const mark = (id: string) => {
  must(fake.projects.find((p) => p["id"] === id))["attach_to_new"] = true;
};
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  brand = fake.addSharedFolder("Brand").id;
  legal = fake.addSharedFolder("Legal").id;
  vi.stubGlobal("fetch", fake.fetch);
  vi.spyOn(Math, "random").mockReturnValue(0); // no wait to spread the load
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const user = userEvent.setup();
const pane = (which: Which) =>
  must(document.querySelector<HTMLElement>(`[data-kaiju-pane="${which}"]`));
const input = (which: Which) =>
  waitFor(() => {
    const box = within(pane(which)).getByLabelText("Message") as HTMLTextAreaElement;
    expect(box.disabled).toBe(false);
    return box;
  }, WAIT);
const chipNames = (which: Which) =>
  within(pane(which))
    .queryAllByRole("button", { name: /^Take .* off this conversation$/ })
    .map((b) => b.getAttribute("aria-label")?.split(" ")[1]);
const takeOff = async (which: Which, name: string) =>
  user.click(
    await within(pane(which)).findByRole("button", { name: `Take ${name} off this conversation` }),
  );
const write = async (which: Which, text: string) => {
  const box = await input(which);
  await user.click(box);
  await user.type(box, text);
};
const created = () => chatRequests(fake, "POST").filter((r) => r.path === "/v1/threads");
const posted = () => chatRequests(fake, "POST").filter((r) => r.path.endsWith("/messages"));
const foldersOf = (threadId: string) => [
  ...must(fake.attached.byThread.get(threadId), "no folders").keys(),
];
/** The thread the nth message went to. */
const threadOf = (n: number) => must(must(posted()[n]).path.split("/")[3]);

async function splitNew() {
  await user.click(
    await within(await waitFor(() => pane("primary"), WAIT)).findByRole("button", {
      name: "Split",
    }),
  );
  const menu = await screen.findByRole("menu", { name: "Split" });
  await user.click(within(menu).getByRole("menuitem", { name: "New conversation in split" }));
  await input("secondary");
}

/** Holds the creation of conversations until `release`, which may refuse it. */
function holdCreation() {
  const real = fake.fetch;
  let release: (answer?: Response) => void = () => undefined;
  const gate = new Promise<Response | undefined>((resolve) => (release = resolve));
  let asked = false;
  const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "POST" || !String(url).endsWith("/v1/threads")) return real(url, init);
    asked = true;
    return (await gate) ?? real(url, init);
  };
  Object.assign(fake, { fetch });
  return { release: (answer?: Response) => release(answer), asked: () => asked };
}
const refusal = () =>
  Response.json({ code: "unavailable", message: "Try again later." }, { status: 503 });

describe("two panes", { timeout: 30_000 }, () => {
  it("New conversation in one pane leaves what the other took off", async () => {
    mark(brand);
    mark(legal);
    openApp(fake);
    await splitNew();
    await takeOff("secondary", "Brand");
    fireEvent.pointerDown(await input("primary"));
    await user.click(await screen.findByRole("button", { name: "New conversation" }));
    expect(chipNames("primary")).toEqual(["Brand", "Legal"]);
    expect(chipNames("secondary")).toEqual(["Legal"]);
    await write("secondary", "Plan{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    expect(foldersOf(threadOf(0))).toEqual([legal]);
  });

  it("sending from one pane leaves the other's folders and project", async () => {
    mark(brand);
    const alpha = fake.addProject("Alpha");
    openApp(fake, undefined, undefined, `?project=${alpha}`);
    await splitNew();
    await takeOff("primary", "Brand");
    await write("secondary", "Plan{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    expect(foldersOf(threadOf(0))).toEqual([brand]);
    expect(fake.thread(threadOf(0)).project_id ?? null).toBeNull();
    expect(chipNames("primary")).toEqual([]);
    await write("primary", "Budget{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(2), WAIT);
    expect(foldersOf(threadOf(1))).toEqual([]);
    expect(fake.thread(threadOf(1)).project_id).toBe(alpha);
  });

  it("closing the first pane takes the second's choices along with its text", async () => {
    mark(brand);
    mark(legal);
    openApp(fake, fake.addThread("Report"));
    await splitNew();
    await takeOff("secondary", "Brand");
    await write("secondary", "Plan");
    await user.click(within(pane("primary")).getByRole("button", { name: "Close this pane" }));
    await waitFor(() => expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull());
    await waitFor(async () => expect((await input("primary")).value).toBe("Plan"), WAIT);
    expect(chipNames("primary")).toEqual(["Legal"]);
    await write("primary", "{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    expect(foldersOf(threadOf(0))).toEqual([legal]);
  });
});

describe("while the conversation is being created", () => {
  it("the choices stay on screen and can't change", async () => {
    mark(brand);
    mark(legal);
    const hold = holdCreation();
    openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await takeOff("primary", "Brand");
    await write("primary", "Plan{Enter}");
    await waitFor(() => expect(hold.asked()).toBe(true));
    const off = within(pane("primary")).getByRole("button", { name: /^Take Legal off/ });
    expect((off as HTMLButtonElement).disabled).toBe(true);
    // From here on, no frame shows the folder that was taken off.
    const seen = new Set<string | undefined>();
    const watch = new MutationObserver(() => chipNames("primary").forEach((n) => seen.add(n)));
    watch.observe(document.body, { childList: true, subtree: true });
    await user.click(screen.getByRole("button", { name: "Shared folders, 1 attached" }));
    const boxes = await screen.findAllByRole("checkbox");
    expect(boxes.every((b) => (b as HTMLInputElement).disabled)).toBe(true);
    act(() => hold.release());
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    await waitFor(() => expect(chipNames("primary")).toEqual([]));
    watch.disconnect();
    expect(seen.has("Brand")).toBe(false);
    expect(foldersOf(threadOf(0))).toEqual([legal]);
  });

  it("the page closed then: no message, and no conversation with the folder", async () => {
    mark(brand);
    const hold = holdCreation();
    const app = openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await takeOff("primary", "Brand");
    await write("primary", "Plan{Enter}");
    await waitFor(() => expect(hold.asked()).toBe(true));
    app.unmount();
    await act(async () => hold.release());
    await waitFor(() => expect(fake.threads.size).toBe(1));
    expect(foldersOf(must([...fake.threads.keys()][0]))).toEqual([]);
  });

  it("a refusal unlocks them, with the text", async () => {
    mark(brand);
    mark(legal);
    const hold = holdCreation();
    openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await takeOff("primary", "Brand");
    await write("primary", "Plan{Enter}");
    await waitFor(() => expect(hold.asked()).toBe(true));
    await act(async () => hold.release(refusal()));
    await waitFor(async () => expect((await input("primary")).value).toBe("Plan"));
    await takeOff("primary", "Legal");
    expect(chipNames("primary")).toEqual([]);
  });

  it("refused after the member went on: the next draft gets the text, not the choices", async () => {
    mark(brand);
    const report = fake.addThread("Report");
    const hold = holdCreation();
    openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await takeOff("primary", "Brand");
    await write("primary", "Plan{Enter}");
    await waitFor(() => expect(hold.asked()).toBe(true));
    act(() => {
      window.history.pushState(null, "", `/?thread=${report}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByRole("button", { name: "Shared folders" });
    await write("primary", "Something else");
    await act(async () => hold.release(refusal()));
    await screen.findByText(/Kaiju had a problem/);
    expect((await input("primary")).value).toBe("Something else");
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await waitFor(async () => expect((await input("primary")).value).toBe("Plan"));
    expect(chipNames("primary")).toEqual(["Brand"]);
  });

  it("refused after its pane was closed: text and choices wait for the next one there", async () => {
    mark(brand);
    const hold = holdCreation();
    openApp(fake, fake.addThread("Report"));
    await splitNew();
    await takeOff("secondary", "Brand");
    await write("secondary", "Plan{Enter}");
    await waitFor(() => expect(hold.asked()).toBe(true));
    await user.click(within(pane("secondary")).getByRole("button", { name: "Close this pane" }));
    await waitFor(() => expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull());
    await act(async () => hold.release(refusal()));
    await splitNew();
    await waitFor(async () => expect((await input("secondary")).value).toBe("Plan"), WAIT);
    expect(chipNames("secondary")).toEqual([]);
  });
});

describe("the pane that sent is gone or went on", { timeout: 30_000 }, () => {
  const closePane = async (which: Which) => {
    await user.click(within(pane(which)).getByRole("button", { name: "Close this pane" }));
    await waitFor(() => expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull());
  };
  const go = (search: string) =>
    act(() => {
      window.history.pushState(null, "", `/${search}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
  /** Brand taken off and "Plan" sent from the second pane; the creation waits. */
  const sendFromSecond = async () => {
    mark(brand);
    mark(legal);
    const hold = holdCreation();
    openApp(fake);
    await splitNew();
    await takeOff("secondary", "Brand");
    await write("secondary", "Plan{Enter}");
    await waitFor(() => expect(hold.asked()).toBe(true));
    return hold;
  };

  it("the first pane closed, then refused: text, choices and error are in the one left", async () => {
    const hold = await sendFromSecond();
    await closePane("primary");
    await write("primary", "And more");
    await act(async () => hold.release(refusal()));
    await waitFor(async () => expect((await input("primary")).value).toBe("Plan\nAnd more"), WAIT);
    expect(await within(pane("primary")).findByText(/Kaiju had a problem/)).toBeTruthy();
    expect(chipNames("primary")).toEqual(["Legal"]);
  });

  it("its pane closed and another split opened, then refused: that one gets them", async () => {
    const hold = await sendFromSecond();
    await closePane("secondary");
    await splitNew();
    await act(async () => hold.release(refusal()));
    await waitFor(async () => expect((await input("secondary")).value).toBe("Plan"), WAIT);
    expect(await within(pane("secondary")).findByText(/Kaiju had a problem/)).toBeTruthy();
    expect(chipNames("secondary")).toEqual(["Legal"]);
    expect((await input("primary")).value).toBe("");
  });

  it("Back to a conversation and to a new one before it is created: that one starts fresh", async () => {
    mark(brand);
    const report = fake.addThread("Report");
    const hold = holdCreation();
    openApp(fake, report);
    await screen.findByRole("button", { name: /^Shared folders/ }, WAIT);
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await takeOff("primary", "Brand");
    await write("primary", "Plan{Enter}");
    await waitFor(() => expect(hold.asked()).toBe(true));
    go(`?thread=${report}`);
    await screen.findByRole("button", { name: "Shared folders" });
    await act(async () => hold.release());
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    go("");
    await waitFor(() => expect(chipNames("primary")).toEqual(["Brand"]), WAIT);
    await takeOff("primary", "Brand");
    expect(chipNames("primary")).toEqual([]);
  });

  it("files sent from the second pane don't come back when the first one closes", async () => {
    const hold = holdCreation();
    const fileId = "00000000-0000-4000-8000-000000000001";
    openApp(fake, undefined, async ({ file: { name, type, size } }) => ({
      ok: true,
      file: { fileId, name, mimeType: type, sizeBytes: size },
    }));
    await splitNew();
    const file = new File(["a,b"], "sales.csv", { type: "text/csv" });
    await user.upload(within(pane("secondary")).getByLabelText("Choose files to attach"), file);
    await within(pane("secondary")).findByText("Ready", undefined, WAIT);
    await write("secondary", "Plan{Enter}");
    await waitFor(() => expect(hold.asked()).toBe(true));
    await closePane("primary");
    await within(pane("primary")).findByRole("button", { name: /Remove sales\.csv/ });
    await act(async () => hold.release());
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    await waitFor(() =>
      expect(within(pane("primary")).queryByRole("button", { name: /Remove sales/ })).toBeNull(),
    );
  });

  describe("both panes have a file, and the first sends and closes", () => {
    const files = (which: Which) =>
      within(pane(which))
        .queryAllByRole("button", { name: /^Remove .*\.csv/ })
        .map((b) => b.getAttribute("aria-label"));
    const attachFile = async (which: Which, name: string) => {
      const file = new File(["a,b"], name, { type: "text/csv" });
      await user.upload(within(pane(which)).getByLabelText("Choose files to attach"), file);
      await within(pane(which)).findByText("Ready", undefined, WAIT);
    };
    const sendFirstAndClose = async () => {
      const hold = holdCreation();
      let n = 0;
      openApp(fake, undefined, async ({ file: { name, type, size } }) => ({
        ok: true,
        file: {
          fileId: `00000000-0000-4000-8000-00000000000${(n += 1)}`,
          name,
          mimeType: type,
          sizeBytes: size,
        },
      }));
      await splitNew();
      await attachFile("primary", "first.csv");
      await attachFile("secondary", "second.csv");
      await write("secondary", "Mine");
      await write("primary", "Plan{Enter}");
      await waitFor(() => expect(hold.asked()).toBe(true));
      await closePane("primary");
      await waitFor(async () => expect((await input("primary")).value).toBe("Mine"), WAIT);
      return hold;
    };

    it("created: the second's new conversation has only its own file", async () => {
      const hold = await sendFirstAndClose();
      expect(files("primary")).toEqual(["Remove second.csv"]);
      await act(async () => hold.release());
      await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
      expect(posted()[0]?.body).toMatchObject({
        file_ids: ["00000000-0000-4000-8000-000000000001"],
      });
      go("");
      await waitFor(() => expect(files("primary")).toEqual(["Remove second.csv"]), WAIT);
    });

    it("refused: its file comes back with its text", async () => {
      const hold = await sendFirstAndClose();
      await act(async () => hold.release(refusal()));
      await waitFor(async () => expect((await input("primary")).value).toContain("Plan"), WAIT);
      expect(files("primary").sort()).toEqual(["Remove first.csv", "Remove second.csv"]);
    });
  });
});

it("an unreadable folder list: says that every marked folder comes, until it is read", async () => {
  mark(brand);
  const real = fake.fetch;
  let broken = true;
  Object.assign(fake, {
    fetch: async (url: RequestInfo | URL, init?: RequestInit) =>
      broken && String(url).includes("kind=folder") ? refusal() : real(url, init),
  });
  openApp(fake);
  const note = await screen.findByText(/starts with every folder that attaches to new/, {}, WAIT);
  broken = false;
  await user.click(within(note).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(chipNames("primary")).toEqual(["Brand"]));
  expect(screen.queryByText(/starts with every folder/)).toBeNull();
});

describe("marks of other people", () => {
  it("a folder taken off stays off when it is marked after the page read the list", async () => {
    openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await user.click(await screen.findByRole("button", { name: "Shared folders" }));
    await user.click(await screen.findByRole("checkbox", { name: "Brand" }));
    await user.click(await screen.findByRole("checkbox", { name: "Brand" }));
    await user.keyboard("{Escape}");
    mark(brand);
    act(() => fake.workspaceEvents.bump("folders"));
    await write("primary", "Plan{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    expect(foldersOf(threadOf(0))).toEqual([]);
  });

  it("one the member ticked stays when it is marked and the mark is taken off again", async () => {
    openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await user.click(await screen.findByRole("button", { name: "Shared folders" }));
    await user.click(await screen.findByRole("checkbox", { name: "Brand" }));
    await user.keyboard("{Escape}");
    mark(brand);
    act(() => fake.workspaceEvents.bump("folders"));
    await user.click(await screen.findByRole("button", { name: "Shared folders, 1 attached" }));
    await screen.findByText("Attached to every new conversation", undefined, WAIT);
    await user.keyboard("{Escape}");
    must(fake.projects.find((p) => p["id"] === brand))["attach_to_new"] = false;
    await write("primary", "Plan{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    expect(foldersOf(threadOf(0))).toEqual([brand]);
  });

  it("one the page never showed is not attached without a word", async () => {
    mark(legal);
    openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await waitFor(() => expect(chipNames("primary")).toEqual(["Legal"]));
    mark(brand);
    await write("primary", "Plan{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    expect(foldersOf(threadOf(0))).toEqual([legal]);
  });
});

describe("other ways to start", () => {
  it("a starter in the composer: what its chips say", async () => {
    mark(brand);
    mark(legal);
    openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await takeOff("primary", "Brand");
    await user.click(await screen.findByRole("button", { name: /Analyse a spreadsheet/ }));
    await waitFor(async () => expect((await input("primary")).value).not.toBe(""));
    await write("primary", "{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    expect(foldersOf(threadOf(0))).toEqual([legal]);
  });

  it("an agent page's conversation waits with every marked folder in sight, to take off", async () => {
    const kaiju = { id: "a-kaiju", scope: "gallery", galleryKey: "kaiju", name: "Kaiju" } as const;
    fake.runnableAgents.push({ ...kaiju, model: null });
    mark(brand);
    openApp(fake);
    await waitFor(() => pane("primary"), WAIT);
    await takeOff("primary", "Brand");
    act(() => requestAgentWithChat({}));
    await waitFor(() => expect(created()).toHaveLength(1), WAIT);
    const button = await screen.findByRole("button", { name: "Shared folders, 1 attached" }, WAIT);
    expect(posted()).toHaveLength(0);
    await user.click(button);
    await user.click(await screen.findByRole("checkbox", { name: "Brand" }));
    await screen.findByText("Took off Brand.");
    await user.keyboard("{Escape}");
    await write("primary", "{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1), WAIT);
    expect(foldersOf(threadOf(0))).toEqual([]);
  });

  it("a fork opens with its source's folders and the marked ones in sight", async () => {
    const t = fake.addThread("Budget");
    const q = fake.addEntry(t, null, { role: "user", content: "What drives revenue?" });
    fake.addEntry(t, q, { role: "assistant", content: [{ type: "text", text: "Renewals." }] });
    fake.attached.start(t, [legal]);
    mark(brand);
    openApp(fake, t);
    await screen.findByText("Renewals.", undefined, WAIT);
    await user.click(must(screen.getAllByRole("button", { name: "Fork to a new thread" })[0]));
    const dialog = await screen.findByRole("dialog", { name: "Fork to a new thread" });
    await user.click(within(dialog).getByRole("button", { name: "Fork" }));
    await waitFor(() => expect(fake.threads.size).toBe(2));
    expect(
      await screen.findByRole("button", { name: "Shared folders, 2 attached" }, WAIT),
    ).toBeTruthy();
    expect(posted()).toHaveLength(0);
  });
});

describe("the rail with two panes", { timeout: 30_000 }, () => {
  const row = () => screen.findByRole("treeitem", { name: "Brand" }, WAIT);
  const choose = async (of: string, item: string) => {
    await user.click(await screen.findByRole("button", { name: `Actions for ${of}` }, WAIT));
    await user.click(await screen.findByRole("menuitem", { name: item }));
  };
  const focus = async (which: Which) => {
    fireEvent.pointerDown(await input(which));
    await waitFor(() => expect(pane(which).hasAttribute("data-kaiju-pane-focused")).toBe(true));
  };
  const openSection = async (name: string) => {
    const head = await screen.findByRole("button", { name: new RegExp(`^${name}`) }, WAIT);
    if (head.getAttribute("aria-expanded") === "false") await user.click(head);
  };

  it("attaches to the focused conversation, marks its folders and says which", async () => {
    const a = fake.addThread("Quarterly report");
    const b = fake.addThread("Quick question");
    openApp(fake, undefined, undefined, `?thread=${a}&thread2=${b}`);
    await input("secondary");
    await openSection("Shared Folders");
    await row();
    await focus("secondary");
    await choose("Brand", "Attach to this conversation");
    await screen.findByText("Attached Brand to “Quick question”");
    expect(foldersOf(b)).toEqual([brand]);
    expect(fake.attached.byThread.get(a)?.size ?? 0).toBe(0);
    await waitFor(async () =>
      expect((await row()).outerHTML).toMatch(/Active in this conversation/),
    );
    await focus("primary");
    await waitFor(async () =>
      expect((await row()).outerHTML).not.toMatch(/Active in this conversation/),
    );
  });

  it("changes the focused pane's new conversation, and moves the focused one", async () => {
    const a = fake.addThread("Quarterly report");
    const alpha = fake.addProject("Alpha");
    openApp(fake, a);
    await splitNew();
    await openSection("Shared Folders");
    await focus("secondary");
    await choose("Brand", "Attach to this conversation");
    await screen.findByText("Attached Brand to the new conversation");
    expect(chipNames("secondary")).toEqual(["Brand"]);
    await openSection("Projects");
    await choose("Alpha", "New conversation in this project");
    const starts = (which: Which) =>
      pane(which).textContent?.startsWith("New conversation in Alpha");
    await waitFor(() => expect(starts("secondary")).toBe(true));
    expect(starts("primary")).toBe(false);
    expect(chipNames("secondary")).toEqual([]);
    await focus("primary");
    await choose("Alpha", "Move this conversation here");
    await screen.findByText("Moved “Quarterly report” to Alpha");
    expect(fake.thread(a).project_id).toBe(alpha);
  });
});
