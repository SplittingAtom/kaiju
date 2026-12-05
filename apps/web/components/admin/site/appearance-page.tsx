"use client";

import type {
  FloorFailure,
  FloorReport,
  LogoColors,
  SiteBranding,
  ThemeSettings,
} from "@kaiju/protocol";
import { useMemo, useState, type FormEvent } from "react";
import {
  getBranding,
  putBranding,
  refreshBranding,
  resetBranding,
  type BrandingChange,
} from "../../../lib/admin/api/site/branding";
import { Button, PageHeader, Section, eventTrigger, useConfirm } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { failureTexts, floorReason } from "./appearance-contrast";
import { AssetField } from "./appearance-asset";
import { IdentityFields, LogoThemeField, nameError } from "./appearance-identity";
import {
  LogoAdvice,
  LogoColourFields,
  colourDraftOf,
  logoColourProblem,
  logoColoursOf,
  type LogoColourDraft,
} from "./appearance-logo-colour";
import { AppearancePreview } from "./appearance-preview";
import { StylePicker, draftOf, floorOf, themeOf, type StyleDraft } from "./appearance-style";
import { previewCss } from "../../../lib/theme/preview-css";

/**
 * Site console → Appearance (KOBE-501, theming plan §6; decisions TH2-TH12): the site's name,
 * logo, dark logo, favicon and style, with a live light/dark preview. Owner and Admin
 * (`site.settings.manage`; the server checks it). Files apply when uploaded; the name and the
 * style with Save. After any change the page asks this web process to refetch the branding
 * (`POST /api/branding/refresh`) and reloads, so the admin sees the real header and title.
 */

const reloadWindow = () => window.location.reload();

export function AppearancePage({
  reloadPage = reloadWindow,
}: {
  /** Reloads the page after a save or a reset (a stub in tests). */
  readonly reloadPage?: () => void;
}) {
  const { state } = useResource(getBranding);
  return (
    <>
      <PageHeader
        title="Appearance"
        description="The site's name, logo, favicon and colours: every page and the sign-in page show them. Colours always keep readable contrast in the light and the dark theme."
      />
      <p className="m-0 mb-2 text-sm text-console-muted">
        Other web replicas pick the change up within 30 seconds.
      </p>
      <ResourceView state={state} label="appearance">
        {(branding) => <AppearanceEditor initial={branding} reloadPage={reloadPage} />}
      </ResourceView>
    </>
  );
}

/** The logo colours that differ from the saved ones (KOBE-899), or nothing. */
function colourChanges(saved: LogoColors, next: LogoColors | null): BrandingChange {
  if (next === null) return {};
  const changed = {
    ...(next.light !== saved.light ? { light: next.light } : {}),
    ...(next.dark !== saved.dark ? { dark: next.dark } : {}),
  };
  return Object.keys(changed).length > 0 ? { logoColors: changed } : {};
}

/** Only what differs from the saved branding (the server wants at least one setting). */
function changesOf(
  saved: SiteBranding,
  appName: string,
  showName: boolean,
  logoThemeColor: boolean,
  draft: StyleDraft,
  colours: LogoColourDraft,
): BrandingChange {
  const name = appName.trim();
  const theme = themeOf(draft);
  return {
    ...(name !== saved.appName ? { appName: name } : {}),
    ...(showName !== saved.showName ? { showName } : {}),
    ...(logoThemeColor !== saved.logoThemeColor ? { logoThemeColor } : {}),
    // The colours are edited only while the logo takes the theme colour.
    ...(logoThemeColor ? colourChanges(saved.logoColors, logoColoursOf(colours)) : {}),
    ...(theme !== null && JSON.stringify(theme) !== JSON.stringify(saved.theme) ? { theme } : {}),
  };
}

/** Why Save is off, when the draft cannot be saved as it stands. */
function blocked(
  appName: string,
  theme: ThemeSettings | null,
  report: FloorReport | null,
  colours: string | null,
): string | null {
  const name = nameError(appName);
  if (name !== null) return `Save is off until the name is fixed: ${name}.`;
  if (theme === null) return "Save is off until the accent is a colour such as #2449c7.";
  return (report === null ? null : floorReason(report)) ?? colours;
}

function AppearanceEditor({
  initial,
  reloadPage,
}: {
  readonly initial: SiteBranding;
  readonly reloadPage: () => void;
}) {
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [saved, setSaved] = useState(initial);
  const [appName, setAppName] = useState(initial.appName);
  const [showName, setShowName] = useState(initial.showName);
  const [logoThemeColor, setLogoThemeColor] = useState(initial.logoThemeColor);
  const [draft, setDraft] = useState(() => draftOf(initial.theme));
  const [colours, setColours] = useState(() => colourDraftOf(initial.logoColors));
  const [refused, setRefused] = useState<readonly FloorFailure[]>([]);

  const theme = useMemo(() => themeOf(draft), [draft]);
  const report = useMemo(() => floorOf(theme), [theme]);
  const previewColours = (logoThemeColor ? logoColoursOf(colours) : null) ?? saved.logoColors;
  const css = useMemo(
    () => previewCss(theme ?? saved.theme, previewColours),
    [theme, saved.theme, previewColours],
  );
  const change = changesOf(saved, appName, showName, logoThemeColor, draft, colours);
  const reason = blocked(
    appName,
    theme,
    report,
    logoThemeColor ? logoColourProblem(colours) : null,
  );
  const unchanged = Object.keys(change).length === 0;
  const preview: SiteBranding = {
    ...saved,
    appName: nameError(appName) === null ? appName.trim() : saved.appName,
    showName,
  };

  /** A draft edit clears the last answer: a refusal no longer describes the draft. */
  function edited<T>(set: (value: T) => void): (value: T) => void {
    return (value) => {
      set(value);
      setRefused([]);
      mutation.clear();
    };
  }

  /** After a change: this web process refetches the branding, then the page reloads. */
  async function applied(next?: SiteBranding) {
    if (next !== undefined) setSaved(next);
    await refreshBranding();
    reloadPage();
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (reason !== null || unchanged) return;
    let failures: readonly FloorFailure[] = [];
    const done = await mutation.run(
      async () => {
        const res = await putBranding(change);
        if (!res.ok) failures = res.failures;
        return res;
      },
      () => "Saved. Reloading…",
    );
    setRefused(failures);
    if (done) await applied();
  }

  /** The suggestion's one click (KOBE-899): the switch on, saved at once. */
  async function onTurnOn() {
    setRefused([]);
    const done = await mutation.run(
      () => putBranding({ logoThemeColor: true }),
      () => "The logo takes the theme colour. Reloading…",
    );
    if (done) await applied();
  }

  async function onReset(e: { currentTarget: EventTarget | null }) {
    const yes = await confirm(
      {
        title: "Reset the appearance to Kaiju's defaults?",
        description:
          "This removes the name, the logos, the favicon and the style. Every page shows the built-in look again, or the defaults your site's chart values set.",
        confirmLabel: "Reset",
      },
      eventTrigger(e),
    );
    if (!yes) return;
    setRefused([]);
    const done = await mutation.run(resetBranding, () => "Defaults restored. Reloading…");
    if (done) await applied();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Appearance">
      <Section
        title="Identity"
        description="Files apply as soon as they are uploaded (the page then reloads); the name waits for Save."
      >
        <IdentityFields
          appName={appName}
          onAppName={edited(setAppName)}
          showName={showName}
          onShowName={edited(setShowName)}
        />
        <LogoThemeField
          checked={logoThemeColor}
          onChange={edited(setLogoThemeColor)}
          saved={saved}
        />
        {logoThemeColor && <LogoColourFields draft={colours} onDraft={edited(setColours)} />}
        <AssetField kind="logo" branding={saved} onApplied={applied} />
        <LogoAdvice saved={saved} onTurnOn={() => void onTurnOn()} pending={mutation.pending} />
        <AssetField kind="logo_dark" branding={saved} onApplied={applied} />
        <AssetField kind="favicon" branding={saved} onApplied={applied} />
      </Section>
      <Section title="Style">
        <StylePicker draft={draft} onDraft={edited(setDraft)} report={report} />
      </Section>
      <Section title="Preview" description="The draft as every page will show it, in both themes.">
        <AppearancePreview branding={preview} css={css} />
      </Section>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          disabled={mutation.pending || unchanged || reason !== null}
          {...(reason === null ? {} : { "aria-describedby": "appearance-save-reason" })}
        >
          Save
        </Button>
        <Button variant="danger" disabled={mutation.pending} onClick={(e) => void onReset(e)}>
          Reset to defaults
        </Button>
      </div>
      {reason !== null && (
        <p id="appearance-save-reason" className="m-0 mt-2 text-sm font-medium text-console-danger">
          {reason}
        </p>
      )}
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      {refused.length > 0 && (
        <ul className="m-0 mt-2 ps-5 text-sm text-console-danger">
          {failureTexts(refused).map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      {confirmDialog}
    </form>
  );
}
