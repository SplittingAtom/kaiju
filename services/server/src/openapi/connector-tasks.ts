import { connectorTaskListSchema } from "@kaiju/protocol";
import { z } from "zod";

/**
 * OpenAPI for a conversation's parked connector tasks (KOBE-987, MCP Tasks extension;
 * `routes/connector-tasks.ts`), generated from the protocol schema the list answers with.
 */

type JsonSchema = Record<string, unknown>;

const schemaOf = (schema: z.ZodType): JsonSchema => {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, {
    io: "output",
    target: "draft-2020-12",
  }) as JsonSchema;
  return rest;
};

const json = (schemaName: string, description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: `#/components/schemas/${schemaName}` } } },
});

const teamHeader = {
  name: "X-Kaiju-Team",
  in: "header",
  required: false,
  description: "The team the client believes is active; must match when sent.",
  schema: { type: "string", format: "uuid" },
};

const uuidPath = (name: string) => ({
  name,
  in: "path",
  required: true,
  schema: { type: "string", format: "uuid" },
});

const ERRORS = {
  "400": json("Error", "`invalid_request`."),
  "401": json("Error", "`unauthenticated`: no session."),
  "403": json("Error", "`not_a_team_member` or `forbidden`."),
  "404": json("Error", "`thread_not_found`: unknown, or not readable by the caller."),
  "409": json("Error", "`no_active_team` or `team_mismatch`."),
};

export function connectorTaskOpenApiPaths(): Record<string, Record<string, unknown>> {
  return {
    "/v1/threads/{id}/connector-tasks": {
      get: {
        operationId: "listConnectorTasks",
        summary: "The long-running connector tasks of a conversation",
        description:
          "Tasks a connector started for the conversation's tool calls (MCP Tasks extension), " +
          "with their state for the tool cards: Kaiju polls them in the background and posts a " +
          "completed task's result into the conversation as a new run. Newest 200, oldest first.",
        parameters: [uuidPath("id"), teamHeader],
        responses: { "200": json("ConnectorTaskList", "The conversation's tasks."), ...ERRORS },
      },
    },
    "/v1/threads/{id}/connector-tasks/{task}/cancel": {
      post: {
        operationId: "cancelConnectorTask",
        summary: "Stop a running connector task",
        description:
          "The conversation's owner stops an open task: Kaiju asks the connector to cancel it " +
          "(cooperative: the connector may still finish it) and does not post its result.",
        parameters: [uuidPath("id"), uuidPath("task"), teamHeader],
        responses: {
          "202": {
            description: "Marked for cancellation.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { state: { const: "cancelling" } },
                  required: ["state"],
                },
              },
            },
          },
          ...ERRORS,
          "403": json("Error", "`not_owner`: only the conversation's owner can stop a task."),
          "404": json("Error", "`thread_not_found`, or `task_not_found`: no such open task."),
        },
      },
    },
  };
}

export function connectorTaskOpenApiSchemas(): Record<string, JsonSchema> {
  return { ConnectorTaskList: schemaOf(connectorTaskListSchema) };
}
