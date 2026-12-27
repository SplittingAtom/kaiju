import { AppWindowIcon } from "lucide-react";
import type { AppIcon } from "../../lib/apps/app-cards";
import { inlineSafeMarkup, sizedLogoMarkup } from "../../lib/theme/inline-logo";
import { cn } from "../../lib/utils";

/**
 * An app's icon in the Workspace Rail (KOBE-1134): its section header and its collapsed-strip
 * icon. The server sends its connector's Icon URL as the logo rules made it (KOBE-562, TH8):
 * the inline-safe themed SVG (inserted, so it takes the theme colour like the generic icon) or a
 * raster `data:` image. Both are checked again here, the SVG by the inline logo's own check
 * (`inlineSafeMarkup`, KOBE-1101); anything it refuses, or no icon, is the generic app icon.
 */

/** The size the rail's icons are drawn at, in CSS pixels. */
const ICON_PX = 16;
/** The server caps an icon at 64 KiB; base64 makes that about 88 000 characters. */
const ICON_MAX_CHARS = 96 * 1024;
const DATA_IMAGE = /^data:image\/(?:png|jpeg|webp|x-icon);base64,[A-Za-z0-9+/]+={0,2}$/;

type Checked =
  | { readonly kind: "svg"; readonly markup: string }
  | { readonly kind: "image"; readonly src: string }
  | null;

function checked(icon: AppIcon | null | undefined): Checked {
  if (icon == null || typeof icon !== "object") return null;
  if ("svg" in icon && typeof icon.svg === "string" && icon.svg.length <= ICON_MAX_CHARS) {
    const markup = inlineSafeMarkup(icon.svg);
    return markup === null ? null : { kind: "svg", markup };
  }
  if ("image" in icon && typeof icon.image === "string" && icon.image.length <= ICON_MAX_CHARS) {
    return DATA_IMAGE.test(icon.image) ? { kind: "image", src: icon.image } : null;
  }
  return null;
}

export function AppIconGlyph({
  icon,
  className,
}: {
  readonly icon: AppIcon | null | undefined;
  readonly className?: string | undefined;
}) {
  const safe = checked(icon);
  if (safe?.kind === "svg") {
    return (
      <span
        aria-hidden="true"
        data-kaiju-app-icon="svg"
        className={cn("inline-flex shrink-0 items-center justify-center", className)}
        // Safe by construction: the server's allowlisted variant, checked again above.
        dangerouslySetInnerHTML={{ __html: sizedLogoMarkup(safe.markup, ICON_PX, ICON_PX) }}
      />
    );
  }
  if (safe?.kind === "image") {
    return (
      // A data: URL (the page CSP's img-src); an <img> never runs anything.
      <img
        src={safe.src}
        alt=""
        aria-hidden="true"
        data-kaiju-app-icon="image"
        width={ICON_PX}
        height={ICON_PX}
        className={cn("shrink-0 object-contain", className)}
      />
    );
  }
  return <AppWindowIcon aria-hidden data-kaiju-app-icon="generic" className={className} />;
}
