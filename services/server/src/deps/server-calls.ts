import type { KaijuDatabase } from "@kaiju/db";
import type { ServerDepsOptions } from "../deps-options.js";
import { appCallDepsFor } from "../apps/call-deps.js";
import type { BackgroundTasks } from "../background.js";
import { createContextStarters } from "../context-starters/service.js";
import { createTranscriptionClient } from "../dictation/client.js";
import { logger } from "../logger.js";
import { createLearningPasses } from "../memory/learn/run.js";
import { createServerCallClient } from "../models/gateway-client.js";
import type { RunAgentResolver } from "../runs/seams.js";
import { NO_SERVER_CALLS, createServerCalls } from "../server-calls/service.js";
import { createSkillEvalJudge } from "../skills/evals/judge.js";
import { createSkillManifestGenerator } from "../skills/manifest/index.js";
import { createTriggerTester } from "../skills/trigger-test/tester.js";
import { createSmartStarters } from "../smart-starters/refresh.js";
import type { ServerDeps } from "./types.js";

export type ServerCallParts = ReturnType<typeof createServerCallParts>;

/**
 * Run-less and after-run calls through the model gateway (KOBE-1109: from createServerDeps,
 * unchanged). Each is undefined, or refuses, when server calls are not configured. Context
 * starters' app-call checks need the finished deps: `finished` returns them once built.
 */
export function createServerCallParts(
  options: ServerDepsOptions,
  db: KaijuDatabase["db"],
  background: BackgroundTasks,
  runAgents: RunAgentResolver,
  finished: () => ServerDeps | undefined,
) {
  // Titles (KOBE-219) and follow-ups (KOBE-222) after a completed run, off its path.
  const serverCallClient = options.serverCalls
    ? createServerCallClient({
        url: options.serverCalls.gatewayUrl,
        key: options.serverCalls.key,
        ...(options.serverCalls.fetch ? { fetch: options.serverCalls.fetch } : {}),
      })
    : undefined;
  const serverCalls = serverCallClient
    ? createServerCalls({
        db,
        client: serverCallClient,
        agents: runAgents,
        background,
        log: logger.child({ component: "server-calls" }),
      })
    : NO_SERVER_CALLS;
  // The skill eval judge (KOBE-326): a server call too, purpose eval_judge.
  const skillEvalJudge = serverCallClient
    ? createSkillEvalJudge({
        db,
        client: serverCallClient,
        log: logger.child({ component: "skill-eval-judge" }),
      })
    : undefined;
  // Create kaiju.skill.yaml with the member's chosen model (KOBE-564): a server call too.
  const skillManifests = serverCallClient
    ? createSkillManifestGenerator({
        db,
        client: serverCallClient,
        log: logger.child({ component: "skill-manifests" }),
      })
    : undefined;
  // The skill builder's trigger test (KOBE-964): a run-less server call too.
  const skillTriggerTests = serverCallClient
    ? createTriggerTester({
        db,
        client: serverCallClient,
        log: logger.child({ component: "skill-trigger-tests" }),
      })
    : undefined;
  // Smart Starters (KOBE-894): a run-less server call too, purpose smart_starters.
  const smartStarters = createSmartStarters({
    db,
    client: serverCallClient,
    log: logger.child({ component: "smart-starters" }),
  });
  // Context-aware starters (KOBE-1001): a run-less server call too, purpose context_starters. The
  // app-call checks (connector samples) need the finished deps, so they are read at call time.
  const contextStarters = createContextStarters({
    db,
    client: serverCallClient,
    objects: options.blobs?.objects,
    scanning: options.uploads?.clamav !== undefined,
    calls: () => {
      const deps = finished();
      if (!deps) throw new Error("context starters: server deps not ready");
      return appCallDepsFor(deps);
    },
    log: logger.child({ component: "context-starters" }),
  });
  // Learning passes (KOBE-393): a server call too, purpose memory_learn, on BackgroundTasks.
  const learningPasses = createLearningPasses({
    db,
    client: serverCallClient,
    background,
    log: logger.child({ component: "memory-learn" }),
  });
  // Composer dictation (KOBE-1070): a server call too, purpose dictation, on POST
  // /v1/audio/transcriptions; only while the Site setting Dictation is Site model.
  const dictation = options.serverCalls
    ? (options.dictation ??
      createTranscriptionClient({
        url: options.serverCalls.gatewayUrl,
        key: options.serverCalls.key,
        ...(options.serverCalls.fetch ? { fetch: options.serverCalls.fetch } : {}),
      }))
    : options.dictation;
  return {
    serverCallClient,
    serverCalls,
    skillEvalJudge,
    skillManifests,
    skillTriggerTests,
    smartStarters,
    contextStarters,
    learningPasses,
    dictation,
  };
}
