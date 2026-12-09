import type { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import type { S3Settings } from "../../../workspace-sync/s3.js";
import { createObjectStoreProbe, probeKey } from "./object-store.js";

// KOBE-929 (SH-2 ac-3), KOBE-950 ac-4: the object-store probe writes, reads back and deletes one
// empty object, so a key scoped to objects (no ListBucket) passes.

const settings: S3Settings = {
  bucket: "bucket-a",
  endpoint: "https://s3.example.test",
  region: "us-east-1",
  forcePathStyle: true,
  prefix: "pre/",
  credentials: null,
};

function client(fail?: { step: string; status?: number; hang?: boolean }) {
  const sent: unknown[] = [];
  const send = async (command: unknown, options?: { abortSignal?: AbortSignal }) => {
    sent.push(command);
    const step =
      command instanceof PutObjectCommand
        ? "put"
        : command instanceof GetObjectCommand
          ? "get"
          : "delete";
    if (fail?.step === step && fail.hang) {
      await new Promise((_, reject) =>
        options?.abortSignal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        ),
      );
    }
    if (fail?.step === step) {
      throw Object.assign(new Error("https://s3.example.test said no"), {
        name: fail.status === 403 ? "AccessDenied" : "TimeoutError",
        $metadata: { httpStatusCode: fail.status },
      });
    }
    if (step === "get") {
      return { Body: { transformToByteArray: async () => new Uint8Array() } };
    }
    return {};
  };
  return { c: { send } as unknown as Pick<S3Client, "send">, sent };
}

describe("createObjectStoreProbe", () => {
  it("writes, reads back and deletes the probe object under the prefix", async () => {
    const { c, sent } = client();
    let t = 0;
    const p = createObjectStoreProbe({
      settings,
      serverId: "kaiju-server-7f9",
      client: c,
      now: () => (t += 50),
    });
    expect(await p.probe()).toEqual({ ok: true, ms: 50 });
    expect(sent.map((x) => (x as { constructor: { name: string } }).constructor.name)).toEqual([
      "PutObjectCommand",
      "GetObjectCommand",
      "DeleteObjectCommand",
    ]);
    // Nothing needs ListBucket (HEAD bucket): an object-scoped key passes.
    expect(sent.some((x) => (x as object).constructor.name === "HeadBucketCommand")).toBe(false);
    expect((sent[1] as GetObjectCommand).input.Key).toBe("pre/kaiju-health/kaiju-server-7f9");
    expect((sent[0] as PutObjectCommand).input).toMatchObject({
      Bucket: "bucket-a",
      Key: "pre/kaiju-health/kaiju-server-7f9",
      ContentLength: 0,
    });
    expect((sent[2] as DeleteObjectCommand).input.Key).toBe("pre/kaiju-health/kaiju-server-7f9");
  });

  it("stops at the failed step and says whether access was denied", async () => {
    const { c, sent } = client({ step: "put", status: 403 });
    const p = createObjectStoreProbe({ settings, serverId: "s", client: c });
    expect(await p.probe()).toMatchObject({ ok: false, step: "put", denied: true });
    // The read is skipped; the delete still runs (the write may have landed).
    expect(sent).toHaveLength(2);
    const get = createObjectStoreProbe({
      settings,
      serverId: "s",
      client: client({ step: "get" }).c,
    });
    expect(await get.probe()).toMatchObject({ ok: false, step: "get", denied: false });
  });

  // Review of #880: spec §8, the probe object is deleted after each probe, whatever failed.
  const names = (sent: unknown[]) =>
    sent.map((x) => (x as { constructor: { name: string } }).constructor.name);

  it("still deletes the object when the read back fails, reporting the read", async () => {
    const { c, sent } = client({ step: "get", status: 403 });
    const p = createObjectStoreProbe({ settings, serverId: "s", client: c });
    expect(await p.probe()).toMatchObject({ ok: false, step: "get", denied: true });
    expect(names(sent)).toEqual(["PutObjectCommand", "GetObjectCommand", "DeleteObjectCommand"]);
  });

  it("still deletes the object when the read back times out", async () => {
    const { c, sent } = client({ step: "get", hang: true });
    const p = createObjectStoreProbe({ settings, serverId: "s", client: c, stepTimeoutMs: 20 });
    expect(await p.probe()).toMatchObject({ ok: false, step: "get", denied: false });
    expect(names(sent)).toEqual(["PutObjectCommand", "GetObjectCommand", "DeleteObjectCommand"]);
  });

  it("tries the delete after a failed write too, and reports the write", async () => {
    const { c, sent } = client({ step: "put" });
    const p = createObjectStoreProbe({ settings, serverId: "s", client: c });
    expect(await p.probe()).toMatchObject({ ok: false, step: "put", denied: false });
    expect(names(sent)).toEqual(["PutObjectCommand", "DeleteObjectCommand"]);
  });

  it("reports a failed delete when the rest passed", async () => {
    const { c } = client({ step: "delete", status: 403 });
    const p = createObjectStoreProbe({ settings, serverId: "s", client: c });
    expect(await p.probe()).toMatchObject({ ok: false, step: "delete", denied: true });
  });

  it("keeps the key to a safe segment", () => {
    expect(probeKey("", "a/b c")).toBe("kaiju-health/a-b-c");
    expect(probeKey("x/", "")).toBe("x/kaiju-health/server");
  });
});
