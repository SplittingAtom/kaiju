import {
  MEMORY_SCOPES,
  memoryDocDetailSchema,
  memoryListResponseSchema,
  memoryPutRequestSchema,
  memoryRestoreRequestSchema,
  memorySearchQuerySchema,
  memorySearchResponseSchema,
} from "@kaiju/protocol";
import { named, type CatalogDetail } from "../../build.js";

// ---- Notes docs and settings -------------------------------------------------------------

const DocDetail = named("MemoryDocDetail", memoryDocDetailSchema);

const projectIdQuery = {
  project_id: { type: "string", format: "uuid", description: "Required for `scope=project`." },
};

export const itemsDetails: Readonly<Record<string, CatalogDetail>> = {
  // Notes docs (`routes/memory/`): storage failures are 503.
  "get /v1/memory": {
    query: {
      scope: { type: "string", enum: [...MEMORY_SCOPES], description: "Whose docs." },
      ...projectIdQuery,
    },
    requiredQuery: ["scope"],
    response: named("MemoryDocList", memoryListResponseSchema),
    errors: ["404", "409", "503"],
  },

  "put /v1/memory": {
    query: projectIdQuery,
    body: named("MemoryPutBody", memoryPutRequestSchema),
    response: DocDetail,
    responseDescription: "The doc as written, with its versions.",
    errors: ["404", "409", "413", "422", "503"],
  },

  "delete /v1/memory/{id}": { status: 204, errors: ["404", "409", "503"] },

  "get /v1/memory/{id}": { response: DocDetail, errors: ["404", "409", "503"] },

  "get /v1/memory/search": {
    query: memorySearchQuerySchema,
    response: named("MemorySearchResponse", memorySearchResponseSchema),
    errors: ["403", "409", "429"],
  },

  "post /v1/memory/{id}/restore": {
    body: named("MemoryRestoreBody", memoryRestoreRequestSchema),
    response: DocDetail,
    errors: ["404", "409", "503"],
  },
};
