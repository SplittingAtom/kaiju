"use client";

import {
  ACCENT_PATTERN,
  DEFAULT_SURFACES,
  LOGO_CONTRAST_MIN,
  checkLogoColours,
  logoContrast,
  type LogoColors,
  type LogoScheme,
  type SiteBranding,
} from "@kaiju/protocol";
import { Button, Field, FOCUS_RING, Notice, TextInput } from "../../ui/console";

/**
 * The themed logo's own colours and the advice around the switch (KOBE-899, docs/theming.md §2):
 * with "Logo takes the theme colour" on, a colour per theme (empty: the theme's text colour),
 * measured live with the server's own rule (3:1 on that theme's header, theme/logo.ts); and for a
 * saved SVG logo the server read as one colour without a background, a one-click suggestion to
 * turn the switch on, plus a warning when the logo's colour is faint on one header.
 */

/** The two fields as typed; "" is the theme's text colour. */
export interface LogoColourDraft {
  readonly light: string;
  readonly dark: string;
}

const SCHEMES = ["light", "dark"] as const;
/** Where the picker starts for an empty field: the other scheme's page, which contrasts. */
const PICKER_START: Readonly<Record<LogoScheme, string>> = {
  light: DEFAULT_SURFACES.dark.page,
  dark: DEFAULT_SURFACES.light.page,
};
const normal = (text: string): string => text.trim().toLowerCase();
/** Ratios are cut, never rounded up, so 2.97:1 never reads as passing. */
const ratioText = (ratio: number): string => (Math.floor(ratio * 10) / 10).toFixed(1);

export function colourDraftOf(colours: LogoColors): LogoColourDraft {
  return { light: colours.light ?? "", dark: colours.dark ?? "" };
}

/** The colours the draft stands for; null while a field holds an incomplete hex. */
export function logoColoursOf(draft: LogoColourDraft): LogoColors | null {
  const out: { light: string | null; dark: string | null } = { light: null, dark: null };
  for (const scheme of SCHEMES) {
    const value = normal(draft[scheme]);
    if (value === "") continue;
    if (!ACCENT_PATTERN.test(value)) return null;
    out[scheme] = value;
  }
  return out;
}

/** Why Save is off for these colours, or null. */
export function logoColourProblem(draft: LogoColourDraft): string | null {
  const colours = logoColoursOf(draft);
  if (colours === null)
    return "Save is off until each logo colour is empty or #rrggbb, such as #1b1b1f.";
  const first = checkLogoColours(colours)[0];
  if (first === undefined) return null;
  return `Save is off until the logo colour stands out in the ${first.scheme} theme (${first.ratio}:1; it needs ${first.required}:1).`;
}

function ColourField({
  scheme,
  value,
  onChange,
}: {
  readonly scheme: LogoScheme;
  readonly value: string;
  readonly onChange: (text: string) => void;
}) {
  const hex = normal(value);
  const valid = hex === "" || ACCENT_PATTERN.test(hex);
  const ratio = hex !== "" && valid ? logoContrast(hex, scheme) : null;
  const faint = ratio !== null && ratio < LOGO_CONTRAST_MIN;
  const error = !valid
    ? "Enter the colour as #rrggbb, or leave it empty for the theme text."
    : faint
      ? `Too faint on the ${scheme} header (${ratioText(ratio)}:1; it needs ${LOGO_CONTRAST_MIN}:1).`
      : null;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Field
        label={`Logo colour, ${scheme} theme`}
        hint={
          hex === ""
            ? "Empty: the theme's text colour."
            : ratio !== null && !faint
              ? `${ratioText(ratio)}:1 on the ${scheme} header.`
              : undefined
        }
        error={error}
      >
        <TextInput
          className="w-32 font-mono"
          value={value}
          placeholder="Theme text"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      </Field>
      <input
        type="color"
        aria-label={`Pick the logo colour for the ${scheme} theme`}
        value={ACCENT_PATTERN.test(hex) ? hex : PICKER_START[scheme]}
        onChange={(e) => onChange(e.target.value)}
        className={`m-0 box-border h-8 w-12 cursor-pointer rounded-md border border-console-control bg-console-bg p-0.5 ${FOCUS_RING}`}
      />
      {hex !== "" && (
        <Button size="sm" onClick={() => onChange("")}>
          Use the theme text in the {scheme} theme
        </Button>
      )}
    </div>
  );
}

/** A colour per theme for the themed logo (and the themed favicon). */
export function LogoColourFields({
  draft,
  onDraft,
}: {
  readonly draft: LogoColourDraft;
  readonly onDraft: (next: LogoColourDraft) => void;
}) {
  return (
    <fieldset className="m-0 mt-3 flex min-w-0 flex-col gap-3 border-0 p-0 ps-6">
      <legend className="mb-1 p-0 text-sm text-console-muted">
        The logo's colour in each theme (also used by an SVG favicon). It must stand out from that
        theme's header (3:1).
      </legend>
      {SCHEMES.map((scheme) => (
        <ColourField
          key={scheme}
          scheme={scheme}
          value={draft[scheme]}
          onChange={(text) => onDraft({ ...draft, [scheme]: text })}
        />
      ))}
    </fieldset>
  );
}

/**
 * Advice for the saved logo while the switch is off: the server read it as one colour (or none)
 * with no full-size background, so taking the theme colour would keep it visible in both themes.
 */
export function LogoAdvice({
  saved,
  onTurnOn,
  pending,
}: {
  readonly saved: SiteBranding;
  /** Saves the switch on at once (one click). */
  readonly onTurnOn: () => void;
  readonly pending: boolean;
}) {
  const paint = saved.logo?.paint;
  if (saved.logoThemeColor || paint === undefined || paint.background) return null;
  const colour = paint.colour;
  const faint =
    colour === null
      ? []
      : SCHEMES.map((scheme) => ({ scheme, ratio: logoContrast(colour, scheme) })).filter(
          (f) => f.ratio < LOGO_CONTRAST_MIN,
        );
  if (!paint.oneColour && faint.length === 0) return null;
  return (
    <>
      {paint.oneColour && (
        <Notice
          tone="info"
          actions={
            <Button size="sm" disabled={pending} onClick={onTurnOn}>
              Turn on Logo takes the theme colour
            </Button>
          }
        >
          This logo is drawn in one colour on a transparent background. With "Logo takes the theme
          colour" on, it is drawn in the theme's text colour, so it stays visible in the light and
          the dark theme.
        </Notice>
      )}
      {faint.map(({ scheme, ratio }) => (
        <Notice key={scheme} tone="warn">
          This logo's colour ({colour}) is hard to see on the {scheme} header ({ratioText(ratio)}:1;
          it needs {LOGO_CONTRAST_MIN}:1).
        </Notice>
      ))}
    </>
  );
}
