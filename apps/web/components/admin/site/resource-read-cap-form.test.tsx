// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../../lib/testing/axe";
import { renderSite, stubApi } from "../testing";
import { ResourceReadCapForm } from "./resource-read-cap-form";

/**
 * KOBE-1122 (CR-6): the most one connector resource read passes on, 4 MiB by default; a Site
 * admin raises or lowers it from 1 to the chart's ceiling.
 */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field = () => screen.getByRole("spinbutton", { name: /Largest resource read/ });

describe("ResourceReadCapForm", () => {
  it("shows the current cap and the ceiling, and passes axe", async () => {
    const { container } = renderSite(
      <ResourceReadCapForm maxMib={4} ceilingMib={16} onSaved={() => {}} />,
    );
    expect((field() as HTMLInputElement).value).toBe("4");
    expect(screen.getByText(/1 to 16 MiB/)).toBeTruthy();
    expect(screen.getByText(/the default is 4/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save read limit" })).toHaveProperty(
      "disabled",
      true,
    );
    await expectNoAxeViolations(container);
  });

  it("refuses a value over the ceiling before sending", async () => {
    const calls = stubApi({});
    renderSite(<ResourceReadCapForm maxMib={4} ceilingMib={16} onSaved={() => {}} />);
    await userEvent.clear(field());
    await userEvent.type(field(), "17");
    expect(screen.getByText("A whole number from 1 to 16.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save read limit" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(calls).toEqual([]);
  });

  it("raises the cap within the ceiling", async () => {
    const onSaved = vi.fn();
    const calls = stubApi({ "PUT /v1/site/settings": [200, { mcpResourceReadMaxMib: 12 }] });
    renderSite(<ResourceReadCapForm maxMib={4} ceilingMib={16} onSaved={onSaved} />);
    await userEvent.clear(field());
    await userEvent.type(field(), "12");
    await userEvent.click(screen.getByRole("button", { name: "Save read limit" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(JSON.parse(String(calls[0]?.body))).toEqual({ mcpResourceReadMaxMib: 12 });
    expect(await screen.findByText(/now pass on up to 12 MiB/)).toBeTruthy();
  });
});
