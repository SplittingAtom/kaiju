// @vitest-environment happy-dom
import type { SiteBranding } from "@kaiju/protocol";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LogoAdvice,
  LogoColourFields,
  colourDraftOf,
  logoColourProblem,
  logoColoursOf,
  type LogoColourDraft,
} from "./site/appearance-logo-colour";

/** KOBE-899: the themed logo's own colours, and advice for a one-colour SVG logo. */
afterEach(cleanup);

const BRANDING: SiteBranding = {
  appName: "Acme",
  showName: true,
  logo: null,
  favicon: null,
  theme: { preset: "default" },
  logoThemeColor: false,
  logoColors: { light: null, dark: null },
};
const withPaint = (paint: NonNullable<SiteBranding["logo"]>["paint"]): SiteBranding => ({
  ...BRANDING,
  logo: { url: "/v1/site/branding/assets/logo?v=a1", paint },
});

describe("logo colour drafts", () => {
  it("turns saved colours into text and back; empty is the theme text", () => {
    expect(colourDraftOf({ light: "#123456", dark: null })).toEqual({ light: "#123456", dark: "" });
    expect(logoColoursOf({ light: " #ABCDEF ", dark: "" })).toEqual({
      light: "#abcdef",
      dark: null,
    });
    expect(logoColoursOf({ light: "#abc", dark: "" })).toBeNull();
  });

  it("says why Save is off: an incomplete hex, or a colour under 3:1 on its header", () => {
    expect(logoColourProblem({ light: "", dark: "" })).toBeNull();
    expect(logoColourProblem({ light: "#1b1b1f", dark: "#f0f0f0" })).toBeNull();
    expect(logoColourProblem({ light: "#12", dark: "" })).toMatch(/#rrggbb/);
    expect(logoColourProblem({ light: "", dark: "#000000" })).toMatch(
      /dark theme.*:1; it needs 3:1/,
    );
  });
});

function Fields({ initial }: { readonly initial: LogoColourDraft }) {
  const [draft, setDraft] = useState(initial);
  return <LogoColourFields draft={draft} onDraft={setDraft} />;
}

describe("<LogoColourFields />", () => {
  it("offers a colour per theme, the theme text by default, with the contrast on its header", async () => {
    render(<Fields initial={{ light: "", dark: "" }} />);
    const light = screen.getByLabelText(/^Logo colour, light theme/) as HTMLInputElement;
    const dark = screen.getByLabelText(/^Logo colour, dark theme/) as HTMLInputElement;
    expect(light.value).toBe("");
    expect(light.placeholder).toBe("Theme text");
    expect(screen.getAllByText(/the theme's text colour/).length).toBeGreaterThan(0);
    await userEvent.type(light, "#123456");
    expect(screen.getByText(/:1 on the light header/)).toBeTruthy();
    await userEvent.type(dark, "#000000");
    expect(screen.getByText(/Too faint on the dark header/)).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Use the theme text in the dark theme" }),
    );
    expect(dark.value).toBe("");
  });
});

describe("<LogoAdvice />", () => {
  it("suggests the switch for a one-colour logo without a background, in one click", async () => {
    const onTurnOn = vi.fn();
    render(
      <LogoAdvice
        saved={withPaint({ oneColour: true, colour: "#000000", background: false })}
        onTurnOn={onTurnOn}
        pending={false}
      />,
    );
    expect(screen.getByText(/drawn in one colour/)).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Turn on Logo takes the theme colour" }),
    );
    expect(onTurnOn).toHaveBeenCalledTimes(1);
  });

  it("warns, with the switch off, when the logo's colour is faint on one header", () => {
    render(
      <LogoAdvice
        saved={withPaint({ oneColour: true, colour: "#000000", background: false })}
        onTurnOn={() => undefined}
        pending={false}
      />,
    );
    expect(screen.getByText(/hard to see on the dark header/)).toBeTruthy();
    expect(screen.queryByText(/hard to see on the light header/)).toBeNull();
  });

  it("stays quiet for a logo with a background, several colours, a raster, or the switch on", () => {
    const cases: SiteBranding[] = [
      withPaint({ oneColour: true, colour: "#2449c7", background: true }),
      withPaint({ oneColour: false, colour: null, background: false }),
      { ...BRANDING, logo: { url: "/v1/site/branding/assets/logo?v=a1" } },
      {
        ...withPaint({ oneColour: true, colour: "#000000", background: false }),
        logoThemeColor: true,
      },
    ];
    for (const saved of cases) {
      const { container } = render(
        <LogoAdvice saved={saved} onTurnOn={() => undefined} pending={false} />,
      );
      expect(container.textContent).toBe("");
      cleanup();
    }
  });
});
