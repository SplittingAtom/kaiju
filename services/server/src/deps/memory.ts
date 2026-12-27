import type { KaijuDatabase } from "@kaiju/db";
import type { ServerDepsOptions } from "../deps-options.js";
import type { BackgroundTasks } from "../background.js";
import { logger } from "../logger.js";
import { MEMORY_VECTOR_BUILD_LOCK, VectorBackfill } from "../memory/embeddings/backfill.js";
import { registerSaveEmbedder } from "../memory/embeddings/save-hook.js";
import { MemoryEmbeddings } from "../memory/embeddings/service.js";
import { createEmbeddingClient } from "../models/embedding-client.js";
import type { ListenClient } from "../pg-listen.js";
import { createPgReconcileLock } from "../sandbox/reconcile-lock.js";

export interface MemoryParts {
  readonly memoryEmbeddings: MemoryEmbeddings;
  readonly memoryVectors: VectorBackfill;
}

/**
 * Memory embeddings and Build vectors (KOBE-409; KOBE-1109: from createServerDeps, unchanged).
 * Registers the item store's save embedder for `database` (KOBE-779).
 */
export function createMemoryParts(
  options: ServerDepsOptions,
  database: KaijuDatabase,
  background: BackgroundTasks,
  listen: ListenClient,
): MemoryParts {
  // Memory embeddings (KOBE-409): a server call too, purpose memory_embed, on POST /v1/embeddings.
  const memoryEmbeddings = new MemoryEmbeddings({
    db: database.db,
    client: options.serverCalls
      ? createEmbeddingClient({
          url: options.serverCalls.gatewayUrl,
          key: options.serverCalls.key,
          ...(options.serverCalls.fetch ? { fetch: options.serverCalls.fetch } : {}),
        })
      : undefined,
    background,
    log: logger.child({ component: "memory-embeddings" }),
    localModel: options.embeddings?.localModel,
    listen,
    ...(options.embeddings?.queryDeadlineMs === undefined
      ? {}
      : { queryDeadlineMs: options.embeddings.queryDeadlineMs }),
  });
  // KOBE-779: every item-store write path embeds through this, after its commit.
  registerSaveEmbedder(database.db, (who, scope, ids) =>
    memoryEmbeddings.afterSave(who, scope, ids),
  );
  const memoryVectors = new VectorBackfill({
    db: database.db,
    embeddings: memoryEmbeddings,
    background,
    log: logger.child({ component: "memory-vectors" }),
    lock: createPgReconcileLock(
      database.pool,
      (err) => logger.warn({ err }, "memory vector build lock connection problem"),
      MEMORY_VECTOR_BUILD_LOCK,
    ),
    ...(options.embeddings?.gatewaySyncWaitMs === undefined
      ? {}
      : { gatewaySyncWaitMs: options.embeddings.gatewaySyncWaitMs }),
  });
  return { memoryEmbeddings, memoryVectors };
}
