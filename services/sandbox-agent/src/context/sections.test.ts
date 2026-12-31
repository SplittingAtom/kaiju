import type { RunSemanticMemory } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import {
  COMPACTION_SUMMARY_PREFIX,
  COMPACTION_SUMMARY_SUFFIX,
  contextMessages,
  sectionsOf,
} from "./sections.js";
import { splitForcedPrompt, splitRenderedPrompt } from "./system-prompt.js";
import { VIEWING_HEADER, viewingContextText } from "../memory/viewing-context.js";
import { memoryContextText, memoryRunFileContent } from "../memory/context.js";

/** Pi 1.0.0's rendered prompt: preamble, then tagged sections joined by blank lines. */
const RENDERED = [
  "You are an expert coding assistant operating inside pi.",
  "<tools>\n- read: Read files\n</tools>",
  "<rules>\n- Be concise\n</rules>",
  "<addendum>\nYou are Kaiju's agent. Follow the team's rules.\n</addendum>",
  "<skills>\n<available_skills>pdf</available_skills>\n</skills>",
  "<cwd>\n/workspace\n</cwd>",
].join("\n\n");

const kinds = (sections: { kind: string; label: string }[]) =>
  sections.map((s) => `${s.kind}:${s.label}`);

describe("system prompt sections (KOBE-470)", () => {
  it("splits Pi's rendered prompt into its named sections", () => {
    expect(kinds(splitRenderedPrompt(RENDERED))).toEqual([
      "system_prompt:Pi's prompt",
      "system_prompt:Tool guidance",
      "system_prompt:Rules",
      "agent_instructions:Agent instructions",
      "skills:Skills",
      "system_prompt:Working directory",
    ]);
    expect(
      splitRenderedPrompt(RENDERED)
        .map((s) => s.text)
        .join("\n\n"),
    ).toBe(RENDERED);
  });

  it("labels Pi 1.10's model and codemode sections, and a model patch after a switch (KOBE-1046)", () => {
    const rendered = [
      "Preamble",
      "<codemode>\n- github: GitHub\n</codemode>",
      "<model>\nYou are powered by the model openai/gpt-fake (provider: kaiju).\n</model>",
      "<cwd>\n/workspace\n</cwd>",
    ].join("\n\n");
    expect(kinds(splitRenderedPrompt(rendered))).toEqual([
      "system_prompt:Pi's prompt",
      "system_prompt:Codemode tools",
      "system_prompt:Model",
      "system_prompt:Working directory",
    ]);
    const patch = {
      role: "system",
      content: "",
      sections: { model: "<model>\nYou are powered by the model b (provider: kaiju).\n</model>" },
      timestamp: 1,
    };
    expect(kinds(sectionsOf([{ role: "user", content: "hi" }, patch]))).toEqual([
      "user_message:User",
      "system_prompt:Model (updated)",
    ]);
  });

  it("labels Pi 1.10's mcp_servers section, the connectors to look up (KOBE-1067)", () => {
    const rendered = [
      "Preamble",
      "<cwd>\n/workspace\n</cwd>",
      "<mcp_servers>\nMCP servers whose tools are not declared to you.\n- mcp__big (tool_search)\n</mcp_servers>",
    ].join("\n\n");
    expect(kinds(splitRenderedPrompt(rendered))).toEqual([
      "system_prompt:Pi's prompt",
      "system_prompt:Working directory",
      "system_prompt:Connectors to look up",
    ]);
  });

  it("keeps what does not parse as one section", () => {
    const odd = "Preamble\n\n<tools>\nnever closed";
    expect(splitRenderedPrompt(odd).map((s) => s.text)).toEqual([
      "Preamble",
      "\n\n<tools>\nnever closed",
    ]);
  });

  const memory = memoryContextText(
    {
      scopes: ["user"],
      indexes: [{ scope: "user", content: "- likes tea", version: 1, truncated: false }],
    },
    "0123456789abcdef",
  ) as string;
  const viewing = viewingContextText(
    { path: "notes.md", sha256: "a".repeat(64), size: 5, content: "hello", truncated: false },
    "fedcba9876543210",
  ) as string;

  it("splits a forced prompt exactly by the run's parts", () => {
    const forced = `${RENDERED}\n\n${memory}\n\n${viewing}`;
    const sections = splitForcedPrompt(forced, { memory, project: "", viewing });
    expect(kinds(sections).slice(-2)).toEqual(["memory:Saved memory", "viewing_file:Viewed file"]);
    expect(sections.at(-1)?.text).toBe(viewing);
    expect(sections.map((s) => s.text).join("\n\n")).toBe(forced);
  });

  it("finds the parts by their headers when the run's parts changed since", () => {
    const forced = `${RENDERED}\n\n${memory}\n\n${viewing}`;
    const sections = splitForcedPrompt(forced, { memory: "other", project: "", viewing: "" });
    expect(kinds(sections).slice(-2)).toEqual(["memory:Saved memory", "viewing_file:Viewed file"]);
    expect(sections.at(-2)?.text).toBe(memory);
  });

  describe("What Kaiju knows (KOBE-383)", () => {
    const base = {
      version: 1,
      kind: "fact",
      pinned: false,
      provenance: { actor_kind: "user", as_of: null, saved_on: "2026-11-01" },
    } as const;
    const semantic: RunSemanticMemory = {
      items: [
        {
          ...base,
          id: "00000000-0000-4000-8000-000000000001",
          scope: "site",
          policy: true,
          statement: "P",
        },
        {
          ...base,
          id: "00000000-0000-4000-8000-000000000002",
          scope: "team",
          policy: false,
          pinned: true,
          statement: "T",
        },
        {
          ...base,
          id: "00000000-0000-4000-8000-000000000003",
          scope: "user",
          policy: false,
          statement: "U",
        },
      ],
      omitted_count: 1,
    };
    const file = memoryRunFileContent(
      {
        scopes: ["user"],
        indexes: [{ scope: "user", content: "- tea", version: 1, truncated: false }],
        semantic,
      },
      "0123456789abcdef",
    );
    const parts = {
      memory: file.text,
      project: "",
      viewing: viewing,
      known: file.known ?? "",
      picks: file.picks ?? "",
      knownSections: file.knownSections ?? [],
      picksSections: file.picksSections ?? [],
    };
    const forced = [RENDERED, parts.known, parts.memory, parts.picks, viewing].join("\n\n");

    it("labels each lane, in the order the prompt carries them", () => {
      const sections = splitForcedPrompt(forced, parts);
      expect(kinds(sections).slice(-5)).toEqual([
        "memory:Policy",
        "memory:Workspace memories (pinned)",
        "memory:Saved memory",
        "memory:Only in this workspace",
        "viewing_file:Viewed file",
      ]);
      // A part's lane sections are joined by one newline, the parts by a blank line.
      const texts = sections.slice(-5).map((s) => s.text);
      expect(`${texts[0]}\n${texts[1]}`).toBe(parts.known);
      expect(texts.slice(2)).toEqual([parts.memory, parts.picks, viewing]);
    });

    it("finds the parts by their headers when the run's parts changed since", () => {
      const sections = splitForcedPrompt(forced, { memory: "other", project: "", viewing: "" });
      expect(kinds(sections).slice(-4)).toEqual([
        "memory:What Kaiju knows",
        "memory:Saved memory",
        "memory:What Kaiju knows for this message",
        "viewing_file:Viewed file",
      ]);
      expect(sections.at(-4)?.text).toBe(parts.known);
      expect(sections.at(-2)?.text).toBe(parts.picks);
    });
  });

  describe("at most one viewed-file section (KOBE-473)", () => {
    const viewingOf = (file: string, content: string) =>
      viewingContextText(
        { path: file, sha256: "b".repeat(64), size: content.length, content, truncated: false },
        "0011223344556677",
      ) as string;
    const viewings = <T extends { kind: string }>(sections: T[]) =>
      sections.filter((s) => s.kind === "viewing_file");
    // A file that quotes the section's own header, as a doc about Kaiju might.
    const quoting = viewingOf("a.md", `# Notes\n\n${VIEWING_HEADER}\nquoted\n`);

    it("splits a file that quotes the viewed-file header into one section", () => {
      const forced = `${RENDERED}\n\n${quoting}`;
      for (const parts of [{ memory: "", project: "", viewing: quoting }, undefined]) {
        const sections = splitForcedPrompt(forced, parts);
        expect(viewings(sections)).toEqual([
          { kind: "viewing_file", label: "Viewed file", text: quoting },
        ]);
      }
    });

    it("splits an older call by its own file when the next run's parts are already written", () => {
      const next = viewingOf("b.md", "beta");
      const sections = splitForcedPrompt(`${RENDERED}\n\n${quoting}`, {
        memory: "",
        project: "",
        viewing: next,
      });
      expect(viewings(sections).map((s) => s.text)).toEqual([quoting]);
    });

    it("has none for a call without a viewed file", () => {
      const parts = { memory: "", project: "", viewing: quoting };
      expect(viewings(splitForcedPrompt(`${RENDERED}\n\n${memory}`, parts))).toEqual([]);
      expect(viewings(splitRenderedPrompt(RENDERED))).toEqual([]);
    });
  });
});

describe("context sections (KOBE-470)", () => {
  it("orders the prompt, tools and messages as the model got them", () => {
    const messages = [
      {
        role: "system",
        content: "",
        sections: { preamble: "Pi", addendum: "<addendum>\nBe Kaiju\n</addendum>" },
        toolsAdded: [{ name: "bash", description: "Run", parameters: { type: "object" } }],
      },
      {
        role: "user",
        content: [
          { type: "text", text: "hi" },
          { type: "image", mimeType: "image/png", data: "" },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hmm" },
          { type: "text", text: "Let me look." },
          { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "bash",
        content: [{ type: "text", text: "a.txt" }],
        isError: true,
      },
      { role: "user", content: `${COMPACTION_SUMMARY_PREFIX}earlier${COMPACTION_SUMMARY_SUFFIX}` },
      { role: "system", content: "", sections: { skills: null } },
    ];
    const sections = sectionsOf(messages);
    expect(kinds(sections)).toEqual([
      "system_prompt:Pi's prompt",
      "agent_instructions:Agent instructions",
      "tool_definitions:bash",
      "user_message:User",
      "assistant_message:Thinking",
      "assistant_message:Assistant",
      "tool_call:bash",
      "tool_result:bash (error)",
      "compaction_summary:Compaction summary",
      "other:Skills (updated): removed",
    ]);
    expect(sections[3]).toMatchObject({ text: "hi\n[image image/png]", images: 1 });
    expect(JSON.parse(sections[6]?.text ?? "")).toEqual({ command: "ls" });
  });

  it("shows connector resource tools and reads as ordinary tool sections (KOBE-1123, spec §4.4)", () => {
    const tool = (name: string) => ({ name, description: name, parameters: { type: "object" } });
    const sections = sectionsOf([
      {
        role: "system",
        content: "",
        sections: { preamble: "Pi" },
        toolsAdded: [tool("list_mcp_resources"), tool("read_mcp_resource")],
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c1",
            name: "read_mcp_resource",
            arguments: { server: "docs", uri: "docs://a/x" },
          },
          {
            type: "toolCall",
            id: "c2",
            name: "read_mcp_resource",
            arguments: { server: "docs", uri: "docs://a/p.png" },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "read_mcp_resource",
        content: [{ type: "text", text: "# Readme" }],
        isError: false,
      },
      {
        role: "toolResult",
        toolCallId: "c2",
        toolName: "read_mcp_resource",
        content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
        isError: false,
      },
    ]);
    expect(kinds(sections)).toEqual([
      "system_prompt:Pi's prompt",
      "tool_definitions:list_mcp_resources",
      "tool_definitions:read_mcp_resource",
      "tool_call:read_mcp_resource",
      "tool_call:read_mcp_resource",
      "tool_result:read_mcp_resource",
      "tool_result:read_mcp_resource",
    ]);
    expect(JSON.parse(sections[3]?.text ?? "")).toEqual({ server: "docs", uri: "docs://a/x" });
    expect(sections[5]).toMatchObject({ text: "# Readme" });
    // The image counts as an image; its bytes are not text.
    expect(sections[6]).toMatchObject({ text: "[image image/png]", images: 1 });
  });

  it("labels a picks note before a user message as memory, whether converted or not (KOBE-658)", () => {
    const note = "## What Kaiju knows for this message\n<<<BEGIN UNTRUSTED MEMORY n>>>\n- fact: x";
    const sections = sectionsOf([
      { role: "user", content: [{ type: "text", text: note }] },
      { role: "custom", customType: "kaiju-memory-picks", content: note },
      { role: "user", content: `${VIEWING_HEADER}\nfile` },
      { role: "user", content: "hi" },
    ]);
    expect(kinds(sections)).toEqual([
      "memory:What Kaiju knows for this message",
      "memory:What Kaiju knows for this message",
      "viewing_file:Viewed file",
      "user_message:User",
    ]);
  });

  it("labels notes and prompt parts written before the rename by their old headers (KOBE-746)", () => {
    const note = "## What Kobe knows for this message\n<<<BEGIN UNTRUSTED MEMORY n>>>\n- fact: x";
    expect(kinds(sectionsOf([{ role: "user", content: note }]))).toEqual([
      "memory:What Kaiju knows for this message",
    ]);
    const held = "## What Kobe knows for this conversation\nHELD";
    const byHeader = splitForcedPrompt(`${RENDERED}\n\n${held}`, undefined);
    expect(kinds(byHeader).at(-1)).toBe("memory:What Kaiju knows for this conversation");
    expect(byHeader.at(-1)?.text).toBe(held);
  });

  it("splits a forced prompt with held picks after the project instructions (KOBE-658)", () => {
    const held = "## What Kaiju knows for this conversation\nHELD";
    const parts = { memory: "", project: "", viewing: "", known: "", picks: "", held };
    const sections = splitForcedPrompt(`${RENDERED}\n\n${held}`, parts);
    expect(kinds(sections).at(-1)).toBe("memory:What Kaiju knows for this conversation");
    const byHeader = splitForcedPrompt(`${RENDERED}\n\n${held}`, undefined);
    expect(kinds(byHeader).at(-1)).toBe("memory:What Kaiju knows for this conversation");
  });

  it("puts a raw Context's prompt and tools first, and converts session summaries", () => {
    const messages = contextMessages({
      systemPrompt: "Be brief",
      tools: [{ name: "read" }],
      messages: [
        { role: "compactionSummary", summary: "S" },
        { role: "custom", customType: "kaiju.app", content: "card" },
      ],
    });
    expect(kinds(sectionsOf(messages))).toEqual([
      "system_prompt:Pi's prompt",
      "tool_definitions:read",
      "compaction_summary:Compaction summary",
      "other:kaiju.app",
    ]);
    expect(sectionsOf(messages)[2]?.text).toBe(
      `${COMPACTION_SUMMARY_PREFIX}S${COMPACTION_SUMMARY_SUFFIX}`,
    );
  });
});

describe("a script's calls (KOBE-1076)", () => {
  const script = (nestedCalls?: unknown) =>
    sectionsOf([
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "codemode",
        content: [{ type: "text", text: "done" }],
        isError: false,
        nestedCalls,
      },
    ])[0];

  it("are named on the script's result, whose text stays what the model got", () => {
    const call = (name: string) => ({ id: "c1/1", name, status: "ok" });
    expect(script({ calls: [call("read"), call("bash"), call("bash")], complete: true })).toEqual({
      kind: "tool_result",
      label: "codemode: 3 calls (read, bash ×2)",
      text: "done",
    });
    expect(script({ calls: [call("read")] })?.label).toBe("codemode: 1 call (read)");
    const many = script({ calls: Array.from({ length: 9 }, (_, i) => call(`t${i}`)) });
    expect(many?.label).toBe("codemode: 9 calls (t0, t1, t2, t3, t4, t5, …)");
  });

  it("no calls, or a record that can't be read, adds nothing", () => {
    for (const nested of [undefined, { calls: [] }, { calls: "x" }, "x", { calls: [null] }])
      expect(script(nested)?.label).toBe("codemode");
  });
});
