import {
  DeleteObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { createS3Client, type S3Settings } from "../../../workspace-sync/s3.js";

/**
 * The object-store probe of the `object_store` check (KOBE-929, spec §4.2): HEAD the bucket, PUT
 * an empty probe object `<prefix>kaiju-health/<server-id>` and DELETE it again (spec §8: it holds
 * no data and is deleted after each probe). Answers which step failed, never the error's text
 * (it may name the endpoint or the bucket).
 */
export type ProbeStep = "head" | "put" | "delete";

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
}): ObjectStoreProbe {
  const { settings } = options;
  const s3 = options.client ?? createS3Client(settings);
  const now = options.now ?? (() => performance.now());
  const Bucket = settings.bucket;
  const Key = probeKey(settings.prefix, options.serverId);
  const step = async (
    name: ProbeStep,
    command: HeadBucketCommand | PutObjectCommand | DeleteObjectCommand,
  ): Promise<ProbeStep | { step: ProbeStep; denied: boolean }> => {
    try {
      await s3.send(command as never, { abortSignal: AbortSignal.timeout(PROBE_STEP_TIMEOUT_MS) });
      return name;
    } catch (err) {
      return { step: name, denied: isDenied(err) };
    }
  };
  return {
    async probe() {
      const started = now();
      const steps: [ProbeStep, () => HeadBucketCommand | PutObjectCommand | DeleteObjectCommand][] =
        [
          ["head", () => new HeadBucketCommand({ Bucket })],
          ["put", () => new PutObjectCommand({ Bucket, Key, Body: "", ContentLength: 0 })],
          ["delete", () => new DeleteObjectCommand({ Bucket, Key })],
        ];
      for (const [name, command] of steps) {
        const r = await step(name, command());
        if (typeof r !== "string") {
          return { ok: false, step: r.step, denied: r.denied, ms: Math.round(now() - started) };
        }
      }
      return { ok: true, ms: Math.round(now() - started) };
    },
  };
}
