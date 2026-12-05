import { describe, expect, it } from "vitest";
import { REFUSED_SVGS, REVIEW_REFUSED_SVGS, jpeg, png, svg } from "../testing/branding-fixtures.js";
import { inspectModelLogo } from "./logo-image.js";

const text = (s: string) => new TextEncoder().encode(s);

/** KOBE-892: an uploaded model or provider logo: PNG or SVG, at most 512 px a side. */
describe("inspectModelLogo", () => {
  it("accepts a PNG up to 512×512 with its size", () => {
    expect(inspectModelLogo(png(512, 256))).toEqual({
      ok: true,
      contentType: "image/png",
      width: 512,
      height: 256,
    });
  });

  it("refuses a larger PNG, naming the limit", () => {
    expect(inspectModelLogo(png(513, 16))).toMatchObject({
      ok: false,
      status: 422,
      code: "image_too_large",
      message: expect.stringMatching(/512 px/),
    });
  });

  it("accepts a clean SVG (its box scaled into 512 px)", () => {
    expect(inspectModelLogo(svg())).toEqual({
      ok: true,
      contentType: "image/svg+xml",
      width: 10,
      height: 10,
    });
    const wide = text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2048 1024"/>');
    expect(inspectModelLogo(wide)).toMatchObject({ ok: true, width: 512, height: 256 });
  });

  it.each([...REVIEW_REFUSED_SVGS, ...REFUSED_SVGS])(
    "refuses a malicious or unsafe SVG: $name",
    ({ bytes }) => {
      expect(inspectModelLogo(bytes)).toMatchObject({
        ok: false,
        status: 422,
        code: "svg_refused",
      });
    },
  );

  it("refuses a script, an event handler and an external reference in an SVG", () => {
    for (const inner of [
      "<script>alert(1)</script>",
      '<rect width="1" height="1" onload="alert(1)"/>',
      '<image href="https://evil.example/x.png"/>',
      '<rect style="fill:url(https://evil.example/x)"/>',
    ]) {
      expect(inspectModelLogo(svg(inner))).toMatchObject({ ok: false, code: "svg_refused" });
    }
  });

  it("refuses other types by their bytes, whatever the name says", () => {
    expect(inspectModelLogo(jpeg())).toMatchObject({
      ok: false,
      status: 415,
      code: "unsupported_type",
    });
    expect(inspectModelLogo(text("GIF89a"))).toMatchObject({ ok: false, status: 415 });
    expect(inspectModelLogo(png(0, 0))).toMatchObject({ ok: false, code: "invalid_image" });
  });
});
