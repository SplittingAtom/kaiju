import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { describe, expect, it } from "vitest";
import { openUpload } from "./parse.js";

const BOUNDARY = "----kaijutest";
const TYPE = `multipart/form-data; boundary=${BOUNDARY}`;

type Part =
  | { readonly field: string; readonly value: string }
  | { readonly file: string; readonly name: string; readonly type?: string; readonly body: string };

function multipart(parts: readonly Part[]): Readable {
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${BOUNDARY}\r\n`));
    if ("field" in p) {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.field}"\r\n\r\n`));
      chunks.push(Buffer.from(`${p.value}\r\n`));
    } else {
      // Browsers send the file name as raw UTF-8 bytes in the quoted parameter.
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${p.file}"; filename="${p.name}"\r\n` +
            `Content-Type: ${p.type ?? "text/plain"}\r\n\r\n`,
          "utf8",
        ),
      );
      chunks.push(Buffer.from(`${p.body}\r\n`));
    }
  }
  chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Readable.from([Buffer.concat(chunks)]);
}

const THREAD = "0b9c3f8e-2d4a-4c1b-9f6e-7a5d3c2b1a00";

describe("openUpload (@fastify/busboy, KOBE-1050)", () => {
  it("opens one file after its text field and streams the bytes", async () => {
    const res = await openUpload(
      TYPE,
      multipart([
        { field: "thread_id", value: THREAD },
        { file: "file", name: "notes.txt", body: "hello world" },
      ]),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.upload.threadId).toBe(THREAD);
    expect(res.upload.name).toBe("notes.txt");
    expect(res.upload.declaredMime).toBe("text/plain");
    expect(await text(res.upload.file)).toBe("hello world");
    expect(await res.upload.finished).toEqual({ extra: false });
  });

  it("keeps a non-ASCII file name as UTF-8", async () => {
    const res = await openUpload(
      TYPE,
      multipart([{ file: "file", name: "Résumé 日本.txt", body: "x" }]),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.upload.name).toBe("Résumé 日本.txt");
    await text(res.upload.file);
  });

  it("reports a second file as extra", async () => {
    const res = await openUpload(
      TYPE,
      multipart([
        { file: "file", name: "a.txt", body: "a" },
        { file: "file", name: "b.txt", body: "b" },
      ]),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    await text(res.upload.file);
    expect(await res.upload.finished).toEqual({ extra: true });
  });

  it("refuses a field sent twice", async () => {
    const res = await openUpload(
      TYPE,
      multipart([
        { field: "thread_id", value: THREAD },
        { field: "thread_id", value: THREAD },
        { file: "file", name: "a.txt", body: "a" },
      ]),
    );
    expect(res).toEqual({ ok: false, reason: "Check the form fields." });
  });

  it("refuses a body with no file", async () => {
    const res = await openUpload(TYPE, multipart([{ field: "thread_id", value: THREAD }]));
    expect(res).toEqual({ ok: false, reason: "No file was sent." });
  });

  it("refuses a request that is not multipart", async () => {
    const res = await openUpload("application/json", Readable.from(["{}"]));
    expect(res).toEqual({ ok: false, reason: "The request must be multipart/form-data." });
  });
});
