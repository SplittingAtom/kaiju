import { describe, expect, it } from "vitest";
import { rosterProposalMessage } from "./agent-roster-messages.js";

const input = {
  appName: "Kaiju",
  to: "ada@example.test",
  roster: "team" as const,
  agentName: "Ledger",
  actorName: "Bo",
  teamName: "Finance",
  publicUrl: "https://kaiju.example.test",
};

describe("roster proposal emails (KOBE-1146)", () => {
  it("tells the admins what was proposed and where to decide", () => {
    const m = rosterProposalMessage({ ...input, kind: "agent.roster.proposal_received" });
    expect(m.subject).toBe("Agent proposal: Ledger for the Finance Workspace's roster");
    expect(m.text).toContain(
      "Bo proposed the agent Ledger for the Finance Workspace's roster on Kaiju.",
    );
    expect(m.text).toContain("https://kaiju.example.test/agents?tab=team");
  });

  it("tells the proposer the decision; the site roster names no Workspace", () => {
    const ok = rosterProposalMessage({
      ...input,
      roster: "site",
      kind: "agent.roster.proposal_approved",
    });
    expect(ok.subject).toBe("Approved: Ledger is on the Site roster");
    expect(ok.text).not.toContain("Finance");
    expect(ok.text).toContain("/agents?tab=site");
    const no = rosterProposalMessage({ ...input, kind: "agent.roster.proposal_declined" });
    expect(no.subject).toBe("Declined: Ledger for the Finance Workspace's roster");
    expect(no.text).toContain("/agents?tab=personal");
  });

  it("keeps names on one line, so a name can't add a mail header", () => {
    const m = rosterProposalMessage({
      ...input,
      agentName: "Ledger\r\nBcc: evil@example.test",
      kind: "agent.roster.proposal_received",
    });
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.subject).toContain("Ledger Bcc: evil@example.test");
  });
});
