import { describe, expect, it } from "vitest";
import {
  PI_LOCKDOWN_ARGS,
  POLICY_CHANNEL_FD,
  EXEC_CHANNEL_FD,
  TOOLS_CHANNEL_FD,
  buildPiLaunch,
} from "./pi-launch.js";

const parentEnv = {
  PATH: "/usr/bin",
  LANG: "C.UTF-8",
  KAIJU_SANDBOX_TOKEN_FILE: "/var/run/kaiju/sandbox-wire/token",
  KAIJU_SERVER_URL: "wss://kaiju",
  ANTHROPIC_API_KEY: "sk-should-never-be-here",
  AWS_SECRET_ACCESS_KEY: "nope",
  NODE_OPTIONS: "--inspect=0.0.0.0:9229",
};
const POLICY = "/opt/kaiju/pi-extensions/kaiju-policy/index.js";
const MODELS = "/opt/kaiju/pi-extensions/kaiju-models/index.js";
const TOOLS = "/opt/kaiju/pi-extensions/kaiju-tools/index.js";
const EXEC = "/opt/kaiju/pi-extensions/kaiju-exec/index.js";
const base = {
  sessionFile: "/s/t.jsonl",
  home: "/home/kaiju",
  policyExtension: POLICY,
};

describe("buildPiLaunch kaiju-tools (KOBE-128)", () => {
  const extensionsOf = (args: readonly string[]) =>
    args.flatMap((a, i) => (a === "--extension" ? [args[i + 1]] : []));

  it("loads kaiju-tools right after kaiju-models and before kaiju-policy, once, with fd 4", () => {
    const launch = buildPiLaunch({
      ...base,
      parentEnv,
      modelsExtension: MODELS,
      toolsExtension: TOOLS,
      extensions: ["builtin:mcp", TOOLS],
    });
    expect(extensionsOf(launch.args)).toEqual(["builtin:mcp", MODELS, TOOLS, POLICY]);
    expect(TOOLS_CHANNEL_FD).toBe(4);
    expect(launch.env.KAIJU_TOOLS_FD).toBe("4");
    expect(launch.toolsChannel).toBe(true);
  });

  it("passes the run's hidden built-ins to kaiju-policy, and keys the process on them (KOBE-776)", () => {
    const hidden = buildPiLaunch({
      ...base,
      parentEnv,
      config: { hidden_tools: ["write", "edit"] },
    });
    expect(hidden.env.KAIJU_HIDDEN_TOOLS).toBe("write,edit");
    const plain = buildPiLaunch({ ...base, parentEnv });
    expect(plain.env.KAIJU_HIDDEN_TOOLS).toBeUndefined();
    expect(hidden.key).not.toBe(plain.key);
    expect(buildPiLaunch({ ...base, parentEnv, config: {} }).key).toBe(plain.key);
  });

  it("KOBE-1121: excludes the resource template listing when no resource connector has templates", () => {
    const server = {
      name: "docs",
      connector_id: "11111111-1111-4111-8111-111111111111",
      tools: [],
      resources: true as const,
    };
    const launch = buildPiLaunch({
      ...base,
      parentEnv,
      mcp: { servers: [server] },
      config: { hidden_tools: ["write"] },
    });
    const at = launch.args.indexOf("--exclude-tools");
    expect(launch.args[at + 1]).toBe("list_mcp_resource_templates");
    expect(launch.env.KAIJU_HIDDEN_TOOLS).toBe("write");
    const templates = buildPiLaunch({
      ...base,
      parentEnv,
      mcp: { servers: [{ ...server, resource_templates: true as const }] },
    });
    expect(templates.args).not.toContain("--exclude-tools");
    expect(templates.key).not.toBe(launch.key);
  });

  it("without it there is no fd 4 and no variable", () => {
    const launch = buildPiLaunch({ ...base, parentEnv });
    expect(extensionsOf(launch.args)).toEqual([POLICY]);
    expect(launch.env.KAIJU_TOOLS_FD).toBeUndefined();
    expect(launch.toolsChannel).toBe(false);
  });

  it("tells the extension to register share_file only with the extension and the files flag", () => {
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS, toolsFiles: true }).env
        .KAIJU_TOOLS_FILES,
    ).toBe("1");
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS }).env.KAIJU_TOOLS_FILES,
    ).toBeUndefined();
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsFiles: true }).env.KAIJU_TOOLS_FILES,
    ).toBeUndefined();
  });

  it("tells the extension to register commit_project only with the extension and the projects flag", () => {
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS, toolsProjects: true }).env
        .KAIJU_TOOLS_PROJECTS,
    ).toBe("1");
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS }).env.KAIJU_TOOLS_PROJECTS,
    ).toBeUndefined();
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsProjects: true }).env.KAIJU_TOOLS_PROJECTS,
    ).toBeUndefined();
  });

  it("tells the extension to register the shared file tools only with both (KOBE-1211)", () => {
    const envOf = (over: object) =>
      buildPiLaunch({ ...base, parentEnv, ...over }).env.KAIJU_TOOLS_SHARED_FILES;
    expect(envOf({ toolsExtension: TOOLS, toolsSharedFiles: true })).toBe("1");
    expect(envOf({ toolsExtension: TOOLS })).toBeUndefined();
    expect(envOf({ toolsSharedFiles: true })).toBeUndefined();
  });

  it("tells the extension to register save_skill_draft only with the extension and the skill drafts flag (KOBE-442)", () => {
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS, toolsSkillDrafts: true }).env
        .KAIJU_TOOLS_SKILL_DRAFTS,
    ).toBe("1");
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS }).env.KAIJU_TOOLS_SKILL_DRAFTS,
    ).toBeUndefined();
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsSkillDrafts: true }).env.KAIJU_TOOLS_SKILL_DRAFTS,
    ).toBeUndefined();
  });

  it("tells the extension to register propose_file_edit only with the extension and the file edits flag (KOBE-462)", () => {
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS, toolsFileEdits: true }).env
        .KAIJU_TOOLS_FILE_EDITS,
    ).toBe("1");
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS }).env.KAIJU_TOOLS_FILE_EDITS,
    ).toBeUndefined();
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsFileEdits: true }).env.KAIJU_TOOLS_FILE_EDITS,
    ).toBeUndefined();
  });

  it("tells the extension to register run_python only with the extension and the notebooks flag (KOBE-464)", () => {
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS, toolsNotebooks: true }).env
        .KAIJU_TOOLS_NOTEBOOKS,
    ).toBe("1");
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS }).env.KAIJU_TOOLS_NOTEBOOKS,
    ).toBeUndefined();
    expect(
      buildPiLaunch({ ...base, parentEnv, toolsNotebooks: true }).env.KAIJU_TOOLS_NOTEBOOKS,
    ).toBeUndefined();
  });

  it("changes the launch key (a Pi without the tools restarts when they are added)", () => {
    const without = buildPiLaunch({ ...base, parentEnv }).key;
    expect(buildPiLaunch({ ...base, parentEnv, toolsExtension: TOOLS }).key).not.toBe(without);
  });
});

describe("buildPiLaunch kaiju-exec (KOBE-167)", () => {
  const extensionsOf = (args: readonly string[]) =>
    args.flatMap((a, i) => (a === "--extension" ? [args[i + 1]] : []));

  it("loads kaiju-exec after kaiju-tools and before kaiju-policy (still last), once, with fd 5", () => {
    const launch = buildPiLaunch({
      ...base,
      parentEnv,
      modelsExtension: MODELS,
      toolsExtension: TOOLS,
      execExtension: EXEC,
      extensions: ["builtin:mcp", EXEC],
    });
    expect(extensionsOf(launch.args)).toEqual(["builtin:mcp", MODELS, TOOLS, EXEC, POLICY]);
    expect(EXEC_CHANNEL_FD).toBe(5);
    expect(launch.env.KAIJU_EXEC_FD).toBe("5");
    expect(launch.execChannel).toBe(true);
  });

  it("without it there is no fd 5 and no variable", () => {
    const launch = buildPiLaunch({ ...base, parentEnv });
    expect(launch.env.KAIJU_EXEC_FD).toBeUndefined();
    expect(launch.execChannel).toBe(false);
  });

  it("changes the launch key (a Pi without the routing restarts when it is switched on)", () => {
    const without = buildPiLaunch({ ...base, parentEnv }).key;
    expect(buildPiLaunch({ ...base, parentEnv, execExtension: EXEC }).key).not.toBe(without);
  });
});

describe("buildPiLaunch kaiju-codemode (KOBE-1076)", () => {
  const CODEMODE = "/opt/kaiju/pi-extensions/kaiju-codemode/index.js";
  const extensionsOf = (args: readonly string[]) =>
    args.flatMap((a, i) => (a === "--extension" ? [args[i + 1]] : []));
  const input = { ...base, parentEnv, execExtension: EXEC, codemodeExtension: CODEMODE };

  it("loads it only when the run's config turns codemode on, right before kaiju-policy, once", () => {
    const on = buildPiLaunch({ ...input, extensions: [CODEMODE], config: { codemode: true } });
    expect(extensionsOf(on.args)).toEqual([EXEC, CODEMODE, POLICY]);
    const off = buildPiLaunch({ ...input, extensions: [CODEMODE], config: {} });
    expect(extensionsOf(off.args)).toEqual([EXEC, POLICY]);
  });

  it("changes the key only when on: a run without it keeps its Pi", () => {
    const { codemodeExtension: _none, ...without } = input;
    const off = buildPiLaunch({ ...input, config: {} }).key;
    expect(off).toBe(buildPiLaunch({ ...without, config: {} }).key);
    expect(buildPiLaunch({ ...input, config: { codemode: true } }).key).not.toBe(off);
  });

  it("does nothing in an image without the extension", () => {
    const { codemodeExtension: _none, ...without } = input;
    const launch = buildPiLaunch({ ...without, config: { codemode: true } });
    expect(extensionsOf(launch.args)).toEqual([EXEC, POLICY]);
  });
});

describe("buildPiLaunch", () => {
  it("runs Pi in RPC mode on the thread's session file, locked down", () => {
    const launch = buildPiLaunch({ ...base, parentEnv });
    expect(launch.args).toEqual([
      "--mode",
      "rpc",
      "--session",
      "/s/t.jsonl",
      "--no-extensions",
      "--no-approve",
      "--no-context-files",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--extension",
      POLICY,
    ]);
    expect(PI_LOCKDOWN_ARGS).toContain("--no-extensions");
  });

  it("always loads kaiju-policy, as the last extension (KOBE-36)", () => {
    const launch = buildPiLaunch({
      ...base,
      parentEnv,
      extensions: [
        "builtin:mcp",
        POLICY,
        "/opt/kaiju/pi-extensions/other.js",
        "/opt/kaiju/pi-extensions/./kaiju-policy/index.js",
      ],
      config: { thinking_level: "high" },
    });
    const extensions = launch.args.flatMap((a, i) =>
      a === "--extension" ? [launch.args[i + 1]] : [],
    );
    expect(extensions).toEqual(["builtin:mcp", "/opt/kaiju/pi-extensions/other.js", POLICY]);
  });

  it("loads kaiju-models right before kaiju-policy when models are wired (KOBE-41), once", () => {
    const launch = buildPiLaunch({
      ...base,
      parentEnv,
      modelsExtension: MODELS,
      extensions: ["builtin:mcp", "/opt/kaiju/pi-extensions/./kaiju-models/index.js"],
    });
    const extensions = launch.args.flatMap((a, i) =>
      a === "--extension" ? [launch.args[i + 1]] : [],
    );
    expect(extensions).toEqual(["builtin:mcp", MODELS, POLICY]);
    // The model is not a launch argument: it changes per run without restarting Pi.
    expect(launch.args.join(" ")).not.toContain("--model");
  });

  it("registers exactly the given skill directories, one --skill each (KOBE-82)", () => {
    const launch = buildPiLaunch({
      ...base,
      parentEnv,
      skillDirs: ["/run/kaiju-skills/sk-aa", "/run/kaiju-skills/sk-bb"],
    });
    const skills = launch.args.flatMap((a, i) => (a === "--skill" ? [launch.args[i + 1]] : []));
    expect(skills).toEqual(["/run/kaiju-skills/sk-aa", "/run/kaiju-skills/sk-bb"]);
    // Explicit paths only: discovery stays off.
    expect(launch.args).toContain("--no-skills");
    expect(buildPiLaunch({ ...base, parentEnv }).args).not.toContain("--skill");
  });

  it("restarts Pi when a skill's bundle changes, not only its name (KOBE-82)", () => {
    const key = (sha256: string) =>
      buildPiLaunch({
        ...base,
        parentEnv,
        config: { skills: ["demo"], skill_bundles: [{ name: "demo", sha256, size: 10 }] },
      }).key;
    expect(key("a".repeat(64))).not.toBe(key("b".repeat(64)));
    expect(key("a".repeat(64))).toBe(key("a".repeat(64)));
  });

  it("builds Pi's environment from an allow-list: no agent config, tokens, keys or inspector", () => {
    const { env } = buildPiLaunch({ ...base, parentEnv });
    expect(env).toEqual({
      PATH: "/usr/bin",
      LANG: "C.UTF-8",
      HOME: "/home/kaiju",
      PI_SKIP_VERSION_CHECK: "1",
      PI_OFFLINE: "1",
      NODE_OPTIONS: "--disable-sigusr1",
      JITI_FS_CACHE: "false",
      NODE_DISABLE_COMPILE_CACHE: "1",
      KAIJU_POLICY_FD: String(POLICY_CHANNEL_FD),
    });
  });

  it("maps thinking level and changes the launch key when config changes, but not for the model", () => {
    const a = buildPiLaunch({ ...base, parentEnv: {} });
    const b = buildPiLaunch({ ...base, parentEnv: {}, config: { thinking_level: "high" } });
    const c = buildPiLaunch({
      ...base,
      parentEnv: {},
      config: {
        model: { alias: "smart", gateway_model: "anthropic/c", api: "anthropic-messages" },
      },
    });
    const d = buildPiLaunch({ ...base, parentEnv: {}, config: { skills: ["csv"] } });
    expect(b.args).toContain("--thinking");
    expect(new Set([a.key, b.key, d.key]).size).toBe(3);
    expect(c.key).toBe(a.key);
    expect(a.env.PATH).toBe("/usr/local/bin:/usr/bin:/bin");
  });

  it("starts Pi on the run's model with kaiju-models, outside the launch key (KOBE-279)", () => {
    const on = (gatewayModel: string | null) =>
      buildPiLaunch({
        ...base,
        parentEnv: {},
        modelsExtension: MODELS,
        model: gatewayModel === null ? null : { gatewayModel, api: "openai-completions" as const },
      });
    const a = on("openai/gpt-fake");
    const b = on("anthropic/claude-fake");
    const none = on(null);
    expect(a.args.slice(a.args.indexOf("--model"))).toEqual(["--model", "kaiju/openai/gpt-fake"]);
    expect(none.args).not.toContain("--model");
    expect(new Set([a.key, b.key, none.key]).size).toBe(1);
    // Without kaiju-models there is no kaiju provider to start on.
    const bare = buildPiLaunch({
      ...base,
      parentEnv: {},
      model: { gatewayModel: "openai/gpt-fake", api: "openai-completions" },
    });
    expect(bare.args).not.toContain("--model");
  });

  it("hands the system prompt over as launch data, never as an argument (KOBE-123)", () => {
    const text = "Be brief. $(touch /tmp/x) `id` ; rm -rf /";
    const launch = buildPiLaunch({ ...base, parentEnv, config: { system_prompt: text } });
    expect(launch.systemPrompt).toBe(text);
    expect(launch.args.join("\n")).not.toContain("Be brief");
    expect(Object.values(launch.env).join("\n")).not.toContain("Be brief");
    expect(launch.key).toContain("Be brief");
  });

  it("has no system prompt for an absent or empty one, and the key changes with it", () => {
    const none = buildPiLaunch({ ...base, parentEnv });
    const empty = buildPiLaunch({ ...base, parentEnv, config: { system_prompt: "" } });
    const some = buildPiLaunch({ ...base, parentEnv, config: { system_prompt: "x" } });
    expect(none.systemPrompt).toBeUndefined();
    expect(empty.systemPrompt).toBeUndefined();
    expect(some.key).not.toBe(none.key);
  });
});

describe("buildPiLaunch per-session MCP (KOBE-111)", () => {
  const extensionsOf = (args: readonly string[]) =>
    args.flatMap((a, i) => (a === "--extension" ? [args[i + 1]] : []));
  const mcp = {
    servers: [
      {
        name: "jira",
        connector_id: "11111111-1111-4111-8111-111111111111",
        tools: [{ name: "get", pi_name: "mcp__jira__get" }],
      },
    ],
  };

  it("loads builtin:mcp first (before kaiju-policy) only when connectors are effective", () => {
    const withMcp = buildPiLaunch({ ...base, parentEnv, modelsExtension: MODELS, mcp });
    expect(extensionsOf(withMcp.args)).toEqual(["builtin:mcp", MODELS, POLICY]);
    expect(withMcp.mcp).toEqual(mcp);
    for (const none of [undefined, { servers: [] }]) {
      const launch = buildPiLaunch({ ...base, parentEnv, ...(none ? { mcp: none } : {}) });
      expect(extensionsOf(launch.args)).toEqual([POLICY]);
      expect(launch.mcp).toBeUndefined();
    }
  });

  it("KOBE-1067: loads Pi's tool_search (before kaiju-policy) only for a deferred connector", () => {
    const deferred = {
      servers: mcp.servers.map((s) => ({ ...s, tool_exposure: "deferred" as const })),
    };
    const launch = buildPiLaunch({ ...base, parentEnv, modelsExtension: MODELS, mcp: deferred });
    expect(extensionsOf(launch.args)).toEqual([
      "builtin:mcp",
      "builtin:tool-search",
      MODELS,
      POLICY,
    ]);
    // Asked for again by the caller: still once.
    const again = buildPiLaunch({
      ...base,
      parentEnv,
      mcp: deferred,
      extensions: ["builtin:tool-search"],
    });
    expect(extensionsOf(again.args)).toEqual(["builtin:mcp", "builtin:tool-search", POLICY]);
    // A change of exposure is a new key: an idle Pi restarts with the new mcp.json.
    expect(buildPiLaunch({ ...base, parentEnv, mcp }).key).not.toBe(
      buildPiLaunch({ ...base, parentEnv, mcp: deferred }).key,
    );
  });

  it("a changed connector set changes the key, so an idle Pi restarts with the new config", () => {
    const a = buildPiLaunch({ ...base, parentEnv, mcp });
    const b = buildPiLaunch({ ...base, parentEnv, mcp: { servers: [] } });
    const c = buildPiLaunch({ ...base, parentEnv, mcp });
    expect(a.key).not.toBe(b.key);
    expect(a.key).toBe(c.key);
  });
});

describe("buildPiLaunch memory (KOBE-157)", () => {
  it("memory is not a launch input: no system prompt text, no key change", () => {
    const config = { system_prompt: "be brief" };
    const launch = buildPiLaunch({ ...base, parentEnv, config, toolsExtension: TOOLS });
    expect(launch.systemPrompt).toBe("be brief");
    expect(launch.key).toBe(
      buildPiLaunch({ ...base, parentEnv, config, toolsExtension: TOOLS, toolsMemory: true }).key,
    );
  });

  it("registers remember/recall and a per-run memory file only with the extension and the flag", () => {
    const launch = (extra: object) => buildPiLaunch({ ...base, parentEnv, ...extra });
    expect(launch({ toolsExtension: TOOLS, toolsMemory: true }).env.KAIJU_TOOLS_MEMORY).toBe("1");
    expect(launch({ toolsExtension: TOOLS, toolsMemory: true }).memoryFile).toBe(true);
    expect(launch({ toolsExtension: TOOLS }).env.KAIJU_TOOLS_MEMORY).toBeUndefined();
    expect(launch({ toolsExtension: TOOLS }).memoryFile).toBe(false);
    expect(launch({ toolsMemory: true }).env.KAIJU_TOOLS_MEMORY).toBeUndefined();
    expect(launch({ toolsMemory: true }).memoryFile).toBe(false);
  });
});
