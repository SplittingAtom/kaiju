// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true},"width":1280,"height":800}
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { chatRequests, composer, openApp } from "./testing";

/**
 * KOBE-451: the composer's + menu. Attach files, Connectors (on or off for this thread, a broken
 * one with its reason and fix), Memory (Learn from this chat, KOBE-395: plus-learn.test.tsx) and
 * Skills (a removable chip sent with the message). No Apps or Browse apps since KOBE-975: card
 * apps open when the agent calls their tool; pickers stay in the rail's Apps tab (Mod+Shift+X).
 */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };
const KEYED = "11111111-1111-4111-8111-111111111111";
const BARE = "22222222-2222-4222-8222-222222222222";
const APP = {
  appId: "a".repeat(64),
  connectorId: KEYED,
  connectorName: "Catalyst",
  iconUrl: null,
  tool: "open_lakehouse_explorer",
  title: "Lakehouse Explorer",
  uri: "ui://catalyst/lakehouse-explorer",
  sha256: "e".repeat(64),
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  fake.chatConnectors.push(
    { connector_id: KEYED, name: "catalyst", problem: null },
    {
      connector_id: BARE,
      name: "github",
      problem: {
        code: "no_key",
        message: "Add your API key for this server.",
        fix: { href: "/me/connectors", label: "My connectors" },
      },
    },
  );
  fake.chatSkills.push("pdf-report", "pretty-html");
  vi.stubGlobal("fetch", fake.fetch);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly cb: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never);
      }
      disconnect() {}
      unobserve() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function answered() {
  const t = fake.addThread("Tables");
  const u = fake.addEntry(t, null, { role: "user", content: "hello" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "hi" }] });
  return t;
}

const plus = () => screen.findByRole("button", { name: "Add to your message" }, WAIT);
async function openMenu() {
  const user = userEvent.setup();
  (await plus()).focus();
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu", {}, WAIT);
  return { user, menu };
}
async function openSub(name: string) {
  const { user, menu } = await openMenu();
  within(menu)
    .getByRole("menuitem", { name: new RegExp(`^${name}`) })
    .focus();
  await user.keyboard("{ArrowRight}");
  return { user, sub: await screen.findByRole("menu", { name }, WAIT) };
}
const posts = (end: string) => chatRequests(fake, "POST").filter((r) => r.path.endsWith(end));

describe("the + menu (ac-1)", { timeout: 30_000 }, () => {
  it("replaces the attach icon: Attach files, Connectors, Memory, Skills", async () => {
    openApp(fake, answered());
    await composer();
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    const { user, menu } = await openMenu();
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Attach files", "Connectors", "Memory", "Skills"]);
    const picker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    await user.click(within(menu).getByRole("menuitem", { name: "Attach files" }));
    expect(picker).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("offers no Apps or Browse apps, even to a member with apps (KOBE-975)", async () => {
    fake.teamApps = [{ ...APP, placement: "rail" }];
    openApp(fake, answered());
    await composer();
    // The rail has read the member's apps (its app section is there) before the menu opens.
    await screen.findByRole("button", { name: /^Lakehouse Explorer/ }, WAIT);
    const { menu } = await openMenu();
    const names = within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(names).toEqual(["Attach files", "Connectors", "Memory", "Skills"]);
    expect(within(menu).queryByRole("menuitem", { name: /Apps/ })).toBeNull();
    expect(menu.querySelector('[data-command="browse-apps"]')).toBeNull();
    expect(menu.querySelector('[data-kaiju-plus="apps"]')).toBeNull();
  });

  it("Escape closes it and gives the focus back to the button", async () => {
    openApp(fake, answered());
    const { user } = await openMenu();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(await plus());
  });
});

describe("Connectors (ac-2, ac-3, ac-6)", { timeout: 30_000 }, () => {
  it("lists the built-in Kaiju connector as always on, with the member's admin tools (KOBE-623)", async () => {
    fake.chatConnectors.unshift({
      connector_id: "6b6f6265-0000-4000-8000-000000000001",
      name: "kaiju",
      problem: null,
      builtin: { kind: "kaiju", admin: "read_write" },
    });
    const t = answered();
    openApp(fake, t);
    const { user, sub } = await openSub("Connectors");
    const kaiju = await within(sub).findByRole("menuitem", { name: /kaiju/ }, WAIT);
    expect(kaiju.getAttribute("aria-disabled")).toBe("true");
    expect(kaiju.textContent).toContain("Docs always on.");
    expect(kaiju.textContent).toContain("read and change");
    expect(within(sub).queryByRole("menuitemcheckbox", { name: /kaiju/ })).toBeNull();
    await user.click(kaiju);
    expect(chatRequests(fake, "PUT").filter((r) => r.path.includes("/connectors/"))).toEqual([]);
  });

  it("toggles a working one for this thread; a broken one shows its reason and fix, no toggle", async () => {
    const t = answered();
    openApp(fake, t);
    const { user, sub } = await openSub("Connectors");
    const on = await within(sub).findByRole("menuitemcheckbox", { name: /catalyst/ }, WAIT);
    expect(on.getAttribute("aria-checked")).toBe("true");
    const broken = within(sub).getByRole("menuitem", { name: /github/ });
    expect(broken.textContent).toContain("Add your API key for this server.");
    expect(broken.textContent).toContain("My connectors");
    expect(within(broken).getByLabelText("Not working")).toBeTruthy();
    expect(within(sub).queryByRole("menuitemcheckbox", { name: /github/ })).toBeNull();
    await user.click(on);
    await waitFor(() => expect(on.getAttribute("aria-checked")).toBe("false"));
    const put = chatRequests(fake, "PUT").find((r) => r.path.includes("/connectors/"));
    expect(put).toMatchObject({
      path: `/v1/threads/${t}/connectors/${KEYED}`,
      body: { enabled: false },
    });
    expect(fake.connectorsOff.get(t)).toEqual(new Set([KEYED]));
  });

  it("says when this Workspace needs its own credential, with the same fix (KOBE-934)", async () => {
    fake.chatConnectors.push({
      connector_id: "33333333-3333-4333-8333-333333333333",
      name: "massive",
      problem: {
        code: "workspace_credential_required",
        message: "This Workspace needs its own credential for this server.",
        fix: { href: "/me/connectors", label: "My connectors" },
      },
    });
    openApp(fake, answered());
    const { sub } = await openSub("Connectors");
    const broken = await within(sub).findByRole("menuitem", { name: /massive/ }, WAIT);
    expect(broken.getAttribute("data-kaiju-connector-problem")).toBe(
      "workspace_credential_required",
    );
    expect(broken.textContent).toContain(
      "This Workspace needs its own credential for this server.",
    );
    expect(broken.textContent).toContain("My connectors");
    expect(within(sub).queryByRole("menuitemcheckbox", { name: /massive/ })).toBeNull();
  });

  it("a new conversation's toggles go with its creation (review MEDIUM-3)", async () => {
    openApp(fake);
    const { user, sub } = await openSub("Connectors");
    const on = await within(sub).findByRole("menuitemcheckbox", { name: /catalyst/ }, WAIT);
    expect(on.getAttribute("aria-disabled")).toBeNull();
    await user.click(on);
    await waitFor(() => expect(on.getAttribute("aria-checked")).toBe("false"));
    expect(chatRequests(fake, "PUT")).toEqual([]);
    await user.keyboard("{Escape}");
    await user.type(await composer(), "first{Enter}");
    await waitFor(() => expect(posts("/messages")).toHaveLength(1));
    const created = chatRequests(fake, "POST").find((r) => r.path === "/v1/threads");
    expect(created?.body).toMatchObject({ connectors_off: [KEYED] });
  });
});

describe("a message sent with a skill (review MEDIUM-2)", { timeout: 30_000 }, () => {
  const LINE =
    'Use the skill "pdf-report" for this message: read its SKILL.md first and follow it.\n\n';
  function skilled() {
    const t = fake.addThread("Skilled");
    const root = fake.addSystemEntry(t, null, "model_change", {
      provider: "kaiju",
      modelId: "kimi",
    });
    const u = fake.addEntry(t, root, { role: "user", content: `${LINE}Q3 report` });
    fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
    return { t, root };
  }

  it("regenerate sends the same text with the same skill", async () => {
    const { t, root } = skilled();
    openApp(fake, t);
    await screen.findByText("done", {}, WAIT);
    await userEvent.setup().click(must(screen.getAllByRole("button", { name: "Regenerate" })[0]));
    await waitFor(() =>
      expect(must(posts("/messages")[0]).body).toEqual({
        content: "Q3 report",
        parent_entry_id: root,
        skill: "pdf-report",
        viewing_from_entry: expect.any(String),
      }),
    );
  });

  it("edit keeps the skill as a chip; removing the chip sends none", async () => {
    const { t, root } = skilled();
    openApp(fake, t);
    await screen.findByText("done", {}, WAIT);
    const user = userEvent.setup();
    await user.click(must(screen.getAllByRole("button", { name: "Edit" })[0]));
    const editor = await screen.findByLabelText("Edit your message");
    expect((editor as HTMLTextAreaElement).value).toBe("Q3 report");
    expect(document.querySelector('[data-kaiju-edit-skill="pdf-report"]')).not.toBeNull();
    await user.type(editor, " for Berlin");
    await user.click(within(must(editor.closest("form"))).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(must(posts("/messages")[0]).body).toEqual({
        content: "Q3 report for Berlin",
        parent_entry_id: root,
        skill: "pdf-report",
      }),
    );
  });

  it("edit without the chip sends no skill", async () => {
    const { t, root } = skilled();
    openApp(fake, t);
    await screen.findByText("done", {}, WAIT);
    const user = userEvent.setup();
    await user.click(must(screen.getAllByRole("button", { name: "Edit" })[0]));
    const editor = await screen.findByLabelText("Edit your message");
    await user.click(screen.getByRole("button", { name: "Remove the skill pdf-report" }));
    await user.click(within(must(editor.closest("form"))).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(must(posts("/messages")[0]).body).toEqual({
        content: "Q3 report",
        parent_entry_id: root,
      }),
    );
  });
});

describe("Skills (ac-4)", { timeout: 30_000 }, () => {
  it("a picked skill is a removable chip and goes with the message, once", async () => {
    const t = answered();
    openApp(fake, t);
    const { user, sub } = await openSub("Skills");
    await user.click(await within(sub).findByRole("menuitem", { name: "pdf-report" }, WAIT));
    const chip = await waitFor(() =>
      must(document.querySelector<HTMLElement>('[data-kaiju-skill-chip="pdf-report"]')),
    );
    expect(chip.textContent).toContain("Skill: pdf-report");
    await user.type(await composer(), "Q3 report{Enter}");
    await waitFor(() => expect(posts("/messages")).toHaveLength(1));
    expect(must(posts("/messages")[0]).body).toMatchObject({
      content: "Q3 report",
      skill: "pdf-report",
    });
    await waitFor(() => expect(document.querySelector("[data-kaiju-skill-chip]")).toBeNull());
  });

  it("greys a connector skill whose connector is not usable here, with the reason (KOBE-1019)", async () => {
    fake.chatSkillsUnavailable.push({
      name: "hubspot-crm-report",
      reason: "connector_unusable",
      connector: "HubSpot",
    });
    openApp(fake, answered());
    const { sub } = await openSub("Skills");
    const item = await within(sub).findByRole("menuitem", { name: /hubspot-crm-report/ }, WAIT);
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("needs the HubSpot connector");
    expect(within(sub).getByRole("menuitem", { name: "pdf-report" })).toBeTruthy();
  });

  it("× removes the chip: nothing is asked of the run", async () => {
    openApp(fake, answered());
    const { user, sub } = await openSub("Skills");
    await user.click(await within(sub).findByRole("menuitem", { name: "pretty-html" }, WAIT));
    await user.click(await screen.findByRole("button", { name: "Remove the skill pretty-html" }));
    expect(document.querySelector("[data-kaiju-skill-chip]")).toBeNull();
  });

  it("a sent message shows its skill as a chip in the history", async () => {
    const t = fake.addThread("Skilled");
    const u = fake.addEntry(t, null, {
      role: "user",
      content:
        'Use the skill "pdf-report" for this message: read its SKILL.md first and follow it.\n\nQ3 report',
    });
    fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
    openApp(fake, t);
    const sent = await waitFor(
      () => must(document.querySelector<HTMLElement>('[data-kaiju-sent-skill="pdf-report"]')),
      WAIT,
    );
    expect(sent.textContent).toBe("Skill: pdf-report");
    expect(screen.getByText("Q3 report")).toBeTruthy();
    expect(screen.queryByText(/read its SKILL\.md/)).toBeNull();
  });
});
