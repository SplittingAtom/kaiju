// Test-only Pi extension (KOBE-881): a stand-in for Exa's MCP `agent_run`, registered under Pi's
// MCP tool name with Exa's plain JSON Schema (as pi-mcp registers it, not TypeBox). It answers with
// the arguments it was executed with, so a test sees exactly what reached the tool.
export default function (pi) {
  pi.registerTool({
    name: "mcp__exa__agent_run",
    label: "exa/agent_run",
    description: "Run Exa Agent (test stand-in)",
    parameters: {
      type: "object",
      $schema: "http://json-schema.org/draft-07/schema#",
      properties: {
        query: { type: "string", minLength: 1 },
        outputSchema: { type: "object", additionalProperties: {} },
        dataSources: { type: "array", items: { type: "string" } },
        numResults: { type: "number" },
      },
    },
    async execute(_toolCallId, params) {
      return { content: [{ type: "text", text: JSON.stringify(params) }], details: {} };
    },
  });
}
