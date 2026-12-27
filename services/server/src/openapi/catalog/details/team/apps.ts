import { UI_RESOURCE_PLACEMENTS } from "@kaiju/db";
import { z } from "zod";
import { callSchema, frameQuerySchema, linkSchema } from "../../../../routes/team-apps.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { tool } from "./shared.js";

// --- MCP Apps ---------------------------------------------------------------------------------

/**
 * KOBE-1134: the connector's Icon URL fetched by the server under the logo rules: inline-safe SVG
 * markup (the themed variant, `currentColor`) or a raster `data:` URL; null: none (generic icon).
 */
const appIcon = nullable({
  oneOf: [
    { ...obj({ svg: str }), additionalProperties: false },
    {
      ...obj({ image: { type: "string", pattern: "^data:image/(png|jpeg|webp|x-icon);base64," } }),
      additionalProperties: false,
    },
  ],
});

const memberAppView = obj({
  appId: str,
  connectorId: uuid,
  connectorName: str,
  iconUrl: nullable(str),
  icon: appIcon,
  tool: str,
  title: str,
  uri: str,
  sha256: str,
  placement: oneOfStrings(...UI_RESOURCE_PLACEMENTS),
});

const AppBridgeTools = named(
  "AppBridgeToolList",
  z.object({
    tools: z.array(
      z.object({
        name: tool.name,
        title: tool.title,
        description: z.string(),
        inputSchema: tool.input_schema,
        outputSchema: tool.output_schema,
        annotations: tool.annotations,
      }),
    ),
  }),
);

export const appsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/apps": {
    response: untyped(
      "MemberAppList",
      obj({
        apps: arr(memberAppView),
        needsKey: arr(obj({ connectorId: uuid, connectorName: str, title: str })),
      }),
    ),
  },

  "post /v1/team/apps/{appId}/calls": {
    body: named("AppCallBody", callSchema),
    response: untyped("AppCallResult", obj({ result: { type: "object" } })),
    responseDescription:
      "The tool's result. Errors here use `{error: {code, message}}`, not the plain envelope.",
    errors: ["404", "413", "422", "429", "502", "503"],
  },

  "post /v1/team/apps/{appId}/links": {
    body: named("AppLinkBody", linkSchema),
    response: untyped(
      "AppLinkDecision",
      obj({ decision: oneOfStrings("open", "confirm"), host: str }),
    ),
    responseDescription:
      "Whether the browser may open the link now or must ask the member first. Errors use `{error: {code, message}}`.",
    errors: ["400", "404", "422", "429"],
  },

  "get /v1/team/apps/{appId}/frame": {
    query: frameQuerySchema,
    produces: "text/html",
    responseDescription: "The app's sandboxed frame document (only into Kaiju's own page).",
    errors: ["404", "409"],
  },

  "get /v1/team/apps/{appId}/template": {
    response: untyped(
      "MemberAppTemplate",
      obj({ html: str, sha256: str, connectorId: uuid, uri: str }),
    ),
    errors: ["404"],
  },

  "get /v1/team/apps/{appId}/tools": {
    response: AppBridgeTools,
    errors: ["404", "429"],
  },
};
