import type { Readable } from "node:stream";
import { Busboy, type BusboyInstance } from "@fastify/busboy";
import type { z } from "zod";
import { uploadFieldsSchema, uploadFileNameSchema } from "@kaiju/protocol";

/**
 * Streaming parse of `POST /v1/uploads` (multipart/form-data): optional text field `thread_id`
 * first, then exactly one file part. Resolves at the file's first byte with its stream, so the
 * caller pipes it to S3 without ever holding the file; `finished` settles when the whole body
 * has been read.
 */
export interface OpenedUpload {
  readonly threadId: string | undefined;
  /** The parsed text fields (by the schema given to {@link openUpload}). */
  readonly fields: Record<string, string | undefined>;
  readonly name: string;
  readonly declaredMime: string;
  readonly file: Readable;
  /** Resolves once the body is fully read; `extra` is true when more than one file was sent. */
  readonly finished: Promise<{ readonly extra: boolean }>;
}

export type OpenResult =
  | { readonly ok: true; readonly upload: OpenedUpload }
  | { readonly ok: false; readonly reason: string };

const MAX_FIELD_BYTES = 256;

/**
 * `fieldsSchema` defaults to the uploads contract's (`thread_id`); the workspace browser (KOBE-184)
 * passes its own (`path`). The same limits and ordering rules apply: text fields before the file.
 */
export function openUpload(
  contentType: string | undefined,
  body: Readable,
  fieldsSchema: z.ZodType<Record<string, string | undefined>> = uploadFieldsSchema,
): Promise<OpenResult> {
  let parser: BusboyInstance;
  try {
    // @fastify/busboy (KOBE-1050 R1): the maintained fork of busboy, with the 0.x event shape.
    parser = new Busboy({
      headers: { "content-type": contentType ?? "" },
      limits: { files: 1, fields: 4, parts: 6, fieldSize: MAX_FIELD_BYTES },
      preservePath: false,
      defCharset: "utf8",
    });
  } catch {
    return Promise.resolve({ ok: false, reason: "The request must be multipart/form-data." });
  }
  return new Promise<OpenResult>((resolve) => {
    const fields: Record<string, string> = {};
    let badField = false;
    let opened = false;
    let extra = false;
    let settle: (r: { extra: boolean }) => void = () => undefined;
    let fail: (err: unknown) => void = () => undefined;
    const finished = new Promise<{ extra: boolean }>((res, rej) => {
      settle = res;
      fail = rej;
    });
    // Unobserved rejections must not crash the process if the caller already gave up.
    finished.catch(() => undefined);
    let current: Readable | undefined;

    parser.on("field", (name, value, nameTruncated, valueTruncated) => {
      if (opened || nameTruncated || valueTruncated || name in fields) badField = true;
      else fields[name] = value;
    });
    parser.on("file", (_name, file, filename, _encoding, mimeType) => {
      if (opened) {
        extra = true;
        file.resume();
        return;
      }
      const reject = (reason: string) => {
        file.resume();
        resolve({ ok: false, reason });
      };
      opened = true;
      const parsedFields = fieldsSchema.safeParse(fields);
      if (badField || !parsedFields.success) return reject("Check the form fields.");
      const name = uploadFileNameSchema.safeParse(filename);
      if (!name.success) return reject("The file name is not valid.");
      current = file;
      resolve({
        ok: true,
        upload: {
          threadId: parsedFields.data.thread_id,
          fields: parsedFields.data,
          name: name.data,
          declaredMime: mimeType,
          file,
          finished,
        },
      });
    });
    parser.on("filesLimit", () => {
      extra = true;
    });
    parser.on("partsLimit", () => {
      badField = true;
    });
    parser.on("fieldsLimit", () => {
      badField = true;
    });
    parser.on("error", (err) => {
      current?.destroy(err as Error);
      fail(err);
      if (!opened) resolve({ ok: false, reason: "The multipart body is malformed." });
    });
    parser.on("finish", () => {
      if (!opened) resolve({ ok: false, reason: "No file was sent." });
      settle({ extra });
    });
    body.once("error", (err) => parser.destroy(err));
    body.pipe(parser);
  });
}
