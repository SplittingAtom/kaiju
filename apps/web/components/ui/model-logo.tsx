import type { ModelLogo } from "@kaiju/protocol";
import { bundledModelLogo, bundledModelLogoUrl } from "@kaiju/protocol";
import { BoxIcon } from "lucide-react";
import { cn } from "../../lib/utils";

/**
 * A provider's or model's logo (KOBE-892), always decorative (`aria-hidden`, empty alt): the
 * name beside it says what it is. A one-colour bundled icon is drawn in the text colour (a CSS
 * mask over the SVG), so it shows in light and dark themes; a coloured icon and an upload are
 * images (an `<img>` never runs an SVG's scripts or loads what it links); no logo, or the
 * default, is a neutral box.
 */
export function ModelLogoIcon({
  logo,
  className,
}: {
  readonly logo: ModelLogo | undefined;
  /** Size it (default 1rem square). */
  readonly className?: string;
}) {
  const box = cn("inline-block size-4 shrink-0", className);
  const icon = logo?.icon ? bundledModelLogo(logo.icon) : undefined;
  if (icon?.mono) {
    const url = `url("${bundledModelLogoUrl(icon.id)}")`;
    return (
      <span
        aria-hidden
        data-model-logo={icon.id}
        className={cn(box, "bg-current")}
        style={{
          maskImage: url,
          WebkitMaskImage: url,
          maskSize: "contain",
          WebkitMaskSize: "contain",
          maskRepeat: "no-repeat",
          WebkitMaskRepeat: "no-repeat",
          maskPosition: "center",
          WebkitMaskPosition: "center",
        }}
      />
    );
  }
  const src = icon ? bundledModelLogoUrl(icon.id) : logo?.url;
  if (src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        data-model-logo={icon?.id ?? "uploaded"}
        className={cn(box, "object-contain")}
        draggable={false}
      />
    );
  }
  return <BoxIcon aria-hidden data-model-logo="default" className={cn(box, "opacity-70")} />;
}

/** How the console names a logo's source (KOBE-892). */
export function modelLogoSourceLabel(logo: ModelLogo | undefined): string {
  if (!logo) return "Default";
  const icon = logo.icon ? bundledModelLogo(logo.icon)?.label : undefined;
  switch (logo.source) {
    case "uploaded":
      return "Uploaded";
    case "chosen":
      return `Chosen: ${icon ?? "bundled icon"}`;
    case "matched":
      return `Automatic: ${icon ?? "bundled icon"}`;
    case "provider":
      return logo.url
        ? "From the provider (uploaded)"
        : `From the provider: ${icon ?? "bundled icon"}`;
    case "default":
      return "Default (no match)";
  }
}
