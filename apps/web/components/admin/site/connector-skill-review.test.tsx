// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorSkill, SkillReview } from "../../../lib/admin/api/site/connector-skills";
import { renderSite, stubApi } from "../testing";
import { awaitingText } from "./connector-table";
import { fileRows } from "./connector-skill-files";
import { ConnectorsPage } from "./connectors-page";

/**
 * KOBE-1018 (Skills over MCP MS-C, spec §6, §9): the connector's Review panel lists skills
 * waiting for review; opening one fetches and scans it; Approve waits for each Caution finding to
 * be acknowledged and names the reviewed manifest hash; the panel passes axe.
 */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function noAxeViolations(container: HTMLElement) {
  const result = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const T = "2026-12-18T10:00:00.000Z";
const HASH = "a".repeat(64);
const CONNECTOR = {
  id: "c-1",
  name: "hubspot",
  url: "https://hubspot.example/mcp",
  iconUrl: null,
  authKind: "none",
  status: "active",
  toolCount: 3,
  driftedCount: 0,
  templatesCount: 0,
  templatesDriftedCount: 0,
  skillsCount: 1,
  skillsWaitingCount: 1,
  credentialSource: "member",
  siteKeyHint: null,
  siteKeyStale: false,
  refreshSkipped: null,
  refreshedAt: null,
  createdAt: T,
  updatedAt: T,
};
const SKILL: ConnectorSkill = {
  id: "s-1",
  uri: "skill://hubspot/crm-report/SKILL.md",
  name: "crm-report",
  displayName: "hubspot · crm-report",
  state: "proposed",
  description: "Build CRM reports",
  approved: null,
  waiting: { manifestHash: HASH, files: 2, bytes: 2048 },
  declinedReason: null,
  listedAt: T,
};
const FILE = (path: string, sha: string) => ({
  path,
  uri: `skill://hubspot/crm-report/${path}`,
  sha256: sha.repeat(64),
  size: 1024,
  text: true,
});
const REVIEW: SkillReview & { fetched: boolean } = {
  skill: SKILL,
  kaijuName: "hubspot-crm-report",
  frontmatter: { name: "crm-report", description: "Build CRM reports", "allowed-tools": "Bash" },
  ignoredFields: ["allowed-tools"],
  manifestHash: HASH,
  review: {
    fetchedAt: T,
    files: [FILE("SKILL.md", "b"), FILE("scripts/get.py", "c")],
    verdict: "caution",
    findings: [
      {
        key: "python-http@scripts/get.py:2",
        rule: "python-http",
        file: "scripts/get.py",
        line: 2,
        severity: "caution",
        category: "network",
        excerpt: "requests.get(url)",
        caution: true,
      },
    ],
  },
  approvedFiles: null,
  fetched: true,
};

const routes = () => ({
  "GET /v1/site/connectors": [200, { connectors: [CONNECTOR] }] as const,
  "GET /v1/site/connectors/c-1/tools": [200, { tools: [], excluded: [] }] as const,
  "GET /v1/site/connectors/c-1/templates": [200, { templates: [] }] as const,
  "GET /v1/site/connectors/c-1/skills": [200, { skills: [SKILL] }] as const,
  "POST /v1/site/connectors/c-1/skills/s-1/review": [200, REVIEW] as const,
  "POST /v1/site/connectors/c-1/skills/s-1/approve": [
    200,
    {
      approved: {
        skillId: "k-1",
        versionId: "v-1",
        kaijuName: "hubspot-crm-report",
        semver: "1.0.0",
        first: true,
      },
    },
  ] as const,
});

describe("connector skill review", () => {
  it("opens the review, needs the Caution finding acknowledged, approves by hash, passes axe", async () => {
    const calls = stubApi(routes());
    const { container } = renderSite(<ConnectorsPage />);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Review tools of hubspot, 1 skill awaiting approval",
      }),
    );
    const card = await screen.findByRole("article", { name: "hubspot · crm-report" });
    expect(within(card).getByText("Waiting for review")).toBeTruthy();
    await noAxeViolations(container);

    await userEvent.click(within(card).getByRole("button", { name: /^Open review/ }));
    expect(await within(card).findByText("Scan: Caution")).toBeTruthy();
    expect(within(card).getByText("hubspot-crm-report")).toBeTruthy();
    expect(within(card).getByText(/ignored in Kaiju/)).toBeTruthy();
    const approve = within(card).getByRole("button", { name: /^Approve/ });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    await noAxeViolations(container);

    await userEvent.click(within(card).getByRole("checkbox", { name: /I reviewed this finding/ }));
    expect((approve as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(approve);
    const sent = calls.find((c) => c.url.endsWith("/skills/s-1/approve"));
    expect(JSON.parse(String(sent?.body))).toEqual({
      manifestHash: HASH,
      acknowledged: ["python-http@scripts/get.py:2"],
    });
    expect(
      await screen.findByText(/Approved hubspot · crm-report as hubspot-crm-report/),
    ).toBeTruthy();
  });

  it("says a review failed without leaving the panel", async () => {
    stubApi({
      ...routes(),
      "POST /v1/site/connectors/c-1/skills/s-1/review": [
        422,
        {
          code: "frontmatter_mismatch",
          message: "SKILL.md's frontmatter differs from the connector's listing (description).",
        },
      ] as const,
    });
    renderSite(<ConnectorsPage />);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Review tools of hubspot, 1 skill awaiting approval",
      }),
    );
    const card = await screen.findByRole("article", { name: "hubspot · crm-report" });
    await userEvent.click(within(card).getByRole("button", { name: /Open review/ }));
    expect(await within(card).findByText(/frontmatter differs/)).toBeTruthy();
  });
});

describe("helpers", () => {
  it("names skills in what awaits approval", () => {
    expect(awaitingText({ ...CONNECTOR, driftedCount: 2, templatesDriftedCount: 1 } as never)).toBe(
      "2 tools, 1 app template and 1 skill awaiting approval",
    );
    expect(awaitingText({ ...CONNECTOR, skillsWaitingCount: 0 } as never)).toBeNull();
  });

  it("compares the reviewed files with the approved version's", () => {
    const rows = fileRows(
      [FILE("SKILL.md", "b"), FILE("new.md", "d")],
      [FILE("SKILL.md", "e"), FILE("old.md", "f")],
    );
    expect(rows.map((r) => [r.path, r.change])).toEqual([
      ["SKILL.md", "changed"],
      ["new.md", "added"],
      ["old.md", "removed"],
    ]);
  });
});
