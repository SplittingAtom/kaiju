import { MODEL_LOGO_MAX_SIDE_PX, type ModelLogoContentType } from "@kaiju/protocol";
import { detectType, pngSize, type RefusedImage } from "../branding/sniff.js";
import { checkSvg } from "../branding/svg.js";

/**
 * An uploaded model or provider logo (KOBE-892): PNG or SVG, the type from the bytes (never the
 * declared type), a PNG at most 512 px a side. An SVG is held to the site logo's rule (theming
 * §2.1, `branding/svg.ts`): anything that could run, load or link something is refused with the
 * reason, never "cleaned" and stored.
 */
export interface AcceptedLogo {
  readonly ok: true;
  readonly contentType: ModelLogoContentType;
  readonly width: number | null;
  readonly height: number | null;
}

const refuse = (
  status: RefusedImage["status"],
  code: RefusedImage["code"],
  message: string,
): RefusedImage => ({ ok: false, status, code, message });

export function inspectModelLogo(bytes: Uint8Array): AcceptedLogo | RefusedImage {
  const type = detectType(bytes);
  if (type === "image/svg+xml") {
    const svg = checkSvg(bytes, MODEL_LOGO_MAX_SIDE_PX);
    if (!svg.ok) return refuse(422, "svg_refused", `This SVG is refused: ${svg.reason}`);
    return {
      ok: true,
      contentType: type,
      width: svg.size?.width ?? null,
      height: svg.size?.height ?? null,
    };
  }
  if (type !== "image/png") {
    return refuse(415, "unsupported_type", "This file type is not accepted here: use PNG or SVG.");
  }
  const size = pngSize(bytes);
  if (size === null || size.width < 1 || size.height < 1) {
    return refuse(422, "invalid_image", "The PNG file is damaged: no image size found.");
  }
  if (size.width > MODEL_LOGO_MAX_SIDE_PX || size.height > MODEL_LOGO_MAX_SIDE_PX) {
    return refuse(
      422,
      "image_too_large",
      `Logos may be at most ${MODEL_LOGO_MAX_SIDE_PX} px on each side; this one is ${size.width}×${size.height}.`,
    );
  }
  return { ok: true, contentType: type, width: size.width, height: size.height };
}
