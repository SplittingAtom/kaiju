import { untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { preview } from "./shared.js";

const buildJob = obj({
  state: oneOfStrings("running", "done", "stopped"),
  model: str,
  startedBy: uuid,
  teamId: nullable(uuid),
  startedAt: dateTime,
  finishedAt: nullable(dateTime),
  embedded: int,
  stopReason: nullable(str),
});

export const vectorsDetails: Readonly<Record<string, CatalogDetail>> = {
  // Vectors (`routes/memory-vectors.ts`, Site admins).
  "get /v1/memory/vectors": {
    response: untyped(
      "MemoryVectorStatus",
      obj({
        pgvector: oneOfStrings("enabled", "available", "missing"),
        columns: bool,
        model: nullable(str),
        model_state: oneOfStrings("ok", "no_model", "provider_missing"),
        server_calls: bool,
        local_model: nullable(str),
        providers: arr(str),
        coverage: nullable(obj({ embedded: int, total: int })),
        job: nullable(buildJob),
        running_elsewhere: bool,
      }),
    ),
  },

  "post /v1/memory/workbench/preview": preview,

  "post /v1/team/memory/workbench/preview": preview,

  "post /v1/memory/vectors/build": {
    body: null,
    status: 202,
    response: untyped("MemoryVectorBuild", obj({ job: buildJob })),
    responseDescription: "The build started.",
    errors: ["409"],
  },
};
