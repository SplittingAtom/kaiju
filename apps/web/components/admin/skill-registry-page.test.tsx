// @vitest-environment happy-dom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOT_READY, REGISTRY_TEAM_HINT, SkillRegistryPage } from "./site/skill-registry-page";
import { MISSING_TEXT } from "./site/skill-backup";
import { renderSite, stubApi } from "./testing";

const PATH = "/v1/site/skills/registry/settings";
const TEAM_PATH = "/v1/site/skills/registry/team";
const TEAM = { id: "t-1", slug: "registry", name: "Registry" };
const settings = (over: Record<string, unknown> = {}) => ({
  ready: false,
  registryTeam: null,
  judgeAlias: null,
  submissionRules: {
    minCases: 3,
    minNegativeCases: 1,
    minPassRate: 0.8,
    minLift: 0,
    minTriggerPrecision: 0.8,
    refuseBlockVerdict: true,
    requireLicense: true,
    requireFreshScorecard: true,
    retriesPerFailingCase: 1,
  },
  evalLimits: { maxConcurrentSandboxes: 4, maxCases: 25, caseWallClockMinutes: 10 },
  importAllowlist: [],
  scanner: { external: false },
  mirror: { enabled: false },
  updatedAt: "2026-10-19T10:00:00.000Z",
  ...over,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Skill Registry settings (KOBE-330)", () => {
  it("says the Registry is not ready until its team is created, and shows the spec's defaults", async () => {
    stubApi({ [`GET ${PATH}`]: [200, settings()] });
    renderSite(<SkillRegistryPage />);
    expect(await screen.findByText(NOT_READY)).toBeTruthy();
    expect(screen.getByText(REGISTRY_TEAM_HINT)).toBeTruthy();
    // No existing team can be picked (review H1).
    expect(screen.queryByLabelText("Registry team")).toBeNull();
    expect((screen.getByLabelText("Eval cases, at least") as HTMLInputElement).value).toBe("3");
    expect(
      (screen.getByLabelText("Pass rate with the skill, at least (0 to 1)") as HTMLInputElement)
        .value,
    ).toBe("0.8");
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  });

  it("creates the dedicated Registry team", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [
        [200, settings()],
        [200, settings({ ready: true, registryTeam: TEAM, updatedAt: "2026-10-19T11:00:00.000Z" })],
      ],
      [`POST ${TEAM_PATH}`]: [201, settings({ ready: true, registryTeam: TEAM })],
    });
    renderSite(<SkillRegistryPage />);
    await screen.findByText(NOT_READY);
    await userEvent.type(screen.getByLabelText("Default model (model alias)"), "chat");
    await userEvent.click(screen.getByRole("button", { name: "Create the Registry team" }));
    expect(await screen.findByText(/Ready\. Site-side runs use the team Registry\./)).toBeTruthy();
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      name: "Skill Registry",
      slug: "skill-registry",
      defaultModelAlias: "chat",
    });
    // Other reviewers re-run only once the grant adds them to the team (KOBE-995).
    expect(screen.getByText(/give other reviewers the Skill reviewer grant/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Site roles" }).getAttribute("href")).toBe(
      "/admin/site/roles#skill-reviewers",
    );
  });

  it("sends no default model when none is typed (KOBE-995)", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [200, settings()],
      [`POST ${TEAM_PATH}`]: [201, settings({ ready: true, registryTeam: TEAM })],
    });
    renderSite(<SkillRegistryPage />);
    await screen.findByText(NOT_READY);
    await userEvent.click(screen.getByRole("button", { name: "Create the Registry team" }));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      name: "Skill Registry",
      slug: "skill-registry",
    });
  });

  it("sends only what changed", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [
        [200, settings({ ready: true, registryTeam: TEAM })],
        [200, settings({ ready: true, registryTeam: TEAM, updatedAt: "2026-10-19T11:00:00.000Z" })],
      ],
      [`PUT ${PATH}`]: [200, settings({ ready: true, registryTeam: TEAM })],
    });
    renderSite(<SkillRegistryPage />);
    const precision = await screen.findByLabelText("Trigger precision, at least (0 to 1)");
    await userEvent.clear(precision);
    await userEvent.type(precision, "0.9");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Registry settings saved.");
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({
      submissionRules: {
        minCases: 3,
        minNegativeCases: 1,
        minPassRate: 0.8,
        minLift: 0,
        minTriggerPrecision: 0.9,
        retriesPerFailingCase: 1,
        refuseBlockVerdict: true,
        requireLicense: true,
        requireFreshScorecard: true,
      },
    });
  });

  const BACKUP = "/v1/site/skills/registry/mirror";
  const URL_ = "https://git.example.org/catalog.git";
  const backup = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    url: URL_,
    branch: "main",
    ready: true,
    missing: [],
    token: { from: "console", username: "x-access-token", hint: "…1234" },
    public: false,
    confirmPublic: false,
    hostInCeiling: true,
    pushed: 4,
    pending: 1,
    failed: 0,
    withdrawn: 2,
    lastPushedAt: "2026-10-22T10:00:00.000Z",
    failures: [],
    ...over,
  });
  const json = (c: { body?: unknown } | undefined) => JSON.parse(String(c?.body)) as unknown;

  it("shows the backup's status, what stops it, its failures and Retry now (KOBE-343)", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [200, settings({ ready: true, registryTeam: TEAM })],
      [`GET ${BACKUP}`]: [
        200,
        backup({
          ready: false,
          missing: ["token"],
          token: null,
          hostInCeiling: false,
          failed: 1,
          failures: [
            {
              registryVersionId: "v-1",
              name: "quarterly-report",
              semver: "1.2.0",
              attempts: 3,
              lastError: "the egress proxy refused git.example.org: 403",
              lastAttemptAt: "2026-10-22T10:00:00.000Z",
              nextAttemptAt: "2026-10-22T10:04:00.000Z",
            },
          ],
        }),
      ],
      [`POST ${BACKUP}/retry`]: [200, { versions: 1 }],
    });
    renderSite(<SkillRegistryPage />);
    expect(await screen.findByText(MISSING_TEXT.token as string)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow git.example.org" })).toBeTruthy();
    expect(screen.getByLabelText("Backup summary").textContent).toMatch(
      /4 pushed · 1 pending · 1 failing/,
    );
    expect(screen.getByText("quarterly-report v1.2.0")).toBeTruthy();
    expect(screen.getByText("the egress proxy refused git.example.org: 403")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(await screen.findByText("Retrying 1 version.")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && c.url === `${BACKUP}/retry`)).toBe(true);
  });

  it("sets the whole backup up, token included, in one save (KOBE-1193 ac-1)", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [200, settings()],
      [`GET ${BACKUP}`]: [
        [200, backup({ enabled: false, url: null, token: null, public: null, missing: ["token"] })],
        [200, backup()],
      ],
      [`PUT ${BACKUP}`]: [200, { saved: true }],
    });
    renderSite(<SkillRegistryPage />);
    await userEvent.click(await screen.findByLabelText("Back up the Catalog to git"));
    await userEvent.type(screen.getByLabelText(/Repository address/), URL_);
    await userEvent.type(screen.getByLabelText("Token"), "push-token-1234");
    await userEvent.click(screen.getByRole("button", { name: "Save backup" }));
    expect(await screen.findByText("Backup saved.")).toBeTruthy();
    expect(json(calls.find((c) => c.method === "PUT"))).toEqual({
      enabled: true,
      url: URL_,
      branch: "main",
      token: "push-token-1234",
    });
    expect(await screen.findByText(/A token is stored \(…1234\)/)).toBeTruthy();
  });

  it("warns about a public repository before the first push (ac-4)", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [200, settings()],
      [`GET ${BACKUP}`]: [
        [200, backup({ public: true, confirmPublic: true, pushed: 0 })],
        [200, backup({ public: true })],
      ],
      [`POST ${BACKUP}/confirm-public`]: [200, { confirmed: true }],
    });
    renderSite(<SkillRegistryPage />);
    expect(await screen.findByText(/Nothing was pushed yet/)).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Back up to this public repository" }),
    );
    expect(await screen.findByText("Anyone can read this repository.")).toBeTruthy();
    expect(json(calls.find((c) => c.method === "POST"))).toEqual({ url: URL_ });
  });

  it("says when the Helm token is used, and that a new address drops a stored one (ac-2)", async () => {
    stubApi({
      [`GET ${PATH}`]: [200, settings()],
      [`GET ${BACKUP}`]: [200, backup({ token: { from: "helm" } })],
    });
    renderSite(<SkillRegistryPage />);
    expect(await screen.findByText(/The token from the Helm values is used/)).toBeTruthy();
    cleanup();
    stubApi({ [`GET ${PATH}`]: [200, settings()], [`GET ${BACKUP}`]: [200, backup()] });
    renderSite(<SkillRegistryPage />);
    await userEvent.type(await screen.findByLabelText(/Repository address/), "x");
    expect(screen.getByText(/Saving a new address removes the stored token/)).toBeTruthy();
  });
});
