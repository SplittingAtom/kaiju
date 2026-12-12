import { agentSkills, type AgentFrontmatter } from "@kaiju/agent-file";
import type { KaijuTx } from "@kaiju/db";
import { defaultNewThreadPin } from "../agents/default-agent.js";
import { resolveAgentPin } from "../agents/versions.js";
import { readVersion } from "../agents/versions/records.js";
import type { AgentAbilities } from "./prompt.js";
import { toolKey } from "./prompt.js";

/**
 * The selected agent's tool and skill names for the model stage (KOBE-1001, CS-7): names only,
 * never instructions, descriptions, connector urls or credentials. Tools are the version's
 * built-ins and the exposed tools of the connectors it may use that the member can use now
 * (`usable`, as the nightly chips read them); skills are the names its file lists. `known` is
 * every tool and skill name the Workspace could offer, for the reply's post-filter.
 */
export interface AgentContext {
  readonly abilities: AgentAbilities;
  readonly known: ReadonlySet<string>;
}

type Usable = ReadonlyMap<string, { readonly name: string; readonly tools: ReadonlySet<string> }>;

/**
 * The agent's abilities, or undefined when the member cannot start a conversation with it (the
 * caller keeps the template chips). `agentId` null is the agent a new conversation starts with.
 */
export async function agentContext(
  tx: KaijuTx,
  viewer: { readonly teamId: string; readonly userId: string },
  agentId: string | null,
  usable: Usable,
): Promise<AgentContext | undefined> {
  let pin;
  if (agentId === null) {
    pin = await defaultNewThreadPin(tx, viewer);
  } else {
    const resolved = await resolveAgentPin(tx, viewer, agentId);
    if (!resolved.ok) return undefined;
    pin = resolved.value;
  }
  const connectorTools = (names: "all" | readonly string[]) =>
    [...usable.values()]
      .filter((c) => names === "all" || names.includes(c.name))
      .flatMap((c) => [...c.tools]);
  const allConnectorTools = connectorTools("all");
  if (pin === null) {
    // No agent: whatever the member's connectors offer, no built-ins named, no skills.
    const tools = unique(allConnectorTools);
    return { abilities: { tools, skills: [] }, known: new Set(tools.map(toolKey)) };
  }
  const version = await readVersion(tx, pin.agentScope, pin.agentId, pin.agentVersion);
  if (!version) return undefined;
  const manifest = version.toolManifest;
  const builtins = manifest.tools.map((t) => t.name);
  const tools = unique([...builtins, ...connectorTools(manifest.connectors)]);
  const skills = unique(agentSkills(version.definition.frontmatter as AgentFrontmatter).names);
  const known = new Set(
    [...tools, ...skills, ...allConnectorTools, ...manifest.excluded.map((e) => e.name)].map(
      toolKey,
    ),
  );
  return { abilities: { tools, skills }, known };
}

const unique = (names: readonly string[]): string[] => [...new Set(names)].sort();
