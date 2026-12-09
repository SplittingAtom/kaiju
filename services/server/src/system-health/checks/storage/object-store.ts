import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { createS3Client, type S3Settings } from "../../../workspace-sync/s3.js";

/**
 * The object-store probe of the `object_store` check (KOBE-929, spec §4.2): PUT an empty probe
 * object `<prefix>kaiju-health/<server-id>`, GET it back and DELETE it (spec §8: it holds no data
 * and is deleted after each probe, also when the read back fails). Object calls only (KOBE-950 ac-4): no HEAD bucket, which needs
 * ListBucket, so a key scoped to objects under the prefix passes while workspace sync works. Each
 * server reuses its one key, so on a versioned bucket the probes leave noncurrent versions and
 * delete markers of that key only (the guide suggests a lifecycle rule). Answers which step
 * failed, never the error's text (it may name the endpoint or the bucket).
 */
export type ProbeStep = "put" | "get" | "delete";

export type ProbeResult =
  | { readonly ok: true; readonly ms: number }
  | { readonly ok: false; readonly step: ProbeStep; readonly denied: boolean; readonly ms: number };

export interface ObjectStoreProbe {
  probe(): Promise<ProbeResult>;
}

/** Each step gives up after this; the slow check's 10 s covers all three. */
export const PROBE_STEP_TIMEOUT_MS = 3_000;

export const PROBE_FOLDER = "kaiju-health/";

/** A server id usable as an object key segment (the pod name; anything else becomes `-`). */
export const probeKey = (prefix: string, serverId: string): string =>
  `${prefix}${PROBE_FOLDER}${serverId.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 128) || "server"}`;

const isDenied = (err: unknown): boolean => {
  const meta = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata;
  const name = (err as { name?: string })?.name;
  return meta?.httpStatusCode === 403 || meta?.httpStatusCode === 401 || name === "AccessDenied";
};

export function createObjectStoreProbe(options: {
  readonly settings: S3Settings;
  readonly serverId: string;
  readonly client?: Pick<S3Client, "send">;
  readonly now?: () => number;
  readonly stepTimeoutMs?: number;
}): ObjectStoreProbe {
  const { settings } = options;
  const s3 = options.client ?? createS3Client(settings);
  const now = options.now ?? (() => performance.now());
  const stepTimeoutMs = options.stepTimeoutMs ?? PROBE_STEP_TIMEOUT_MS;
  const Bucket = settings.bucket;
  const Key = probeKey(settings.prefix, options.serverId);
  type Command = PutObjectCommand | GetObjectCommand | DeleteObjectCommand;
  type Failure = { readonly step: ProbeStep; readonly denied: boolean };
  /** Runs one step; its failure, or undefined. Never throws. */
  const step = async (name: ProbeStep, command: Command): Promise<Failure | undefined> => {
    try {
      const abortSignal = AbortSignal.timeout(stepTimeoutMs);
      const out = (await s3.send(command as never, { abortSignal })) as {
        Body?: { transformToByteArray?: () => Promise<Uint8Array> };
      };
      // Read the (empty) body, so the connection goes back to the pool.
      await out?.Body?.transformToByteArray?.();
      return undefined;
    } catch (err) {
      return { step: name, denied: isDenied(err) };
    }
  };
  return {
    async probe() {
      const started = now();
      const put = await step(
        "put",
        new PutObjectCommand({ Bucket, Key, Body: "", ContentLength: 0 }),
      );
      const get = put ?? (await step("get", new GetObjectCommand({ Bucket, Key })));
      // Spec §8: once the write was sent the object is deleted, whatever failed (the write may
      // have landed even when its answer was lost). The first failing step is reported.
      const del = await step("delete", new DeleteObjectCommand({ Bucket, Key }));
      const failed = put ?? get ?? del;
      const ms = Math.round(now() - started);
      return failed === undefined ? { ok: true, ms } : { ok: false, ...failed, ms };
    },
  };
}
