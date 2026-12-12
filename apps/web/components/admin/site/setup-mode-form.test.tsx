// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubApi } from "../testing";
import { SetupModeForm } from "./setup-mode-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Setup mode form", () => {
  it("turns Setup mode on and says it ends after 7 days", async () => {
    const calls = stubApi({ "PUT /v1/site/settings": [200, { skillsSetupMode: true }] });
    const onSaved = vi.fn();
    render(<SetupModeForm on={false} until={null} onSaved={onSaved} />);
    const save = screen.getByRole("button", { name: "Save Setup mode" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/turns itself off after 7 days/)).toBeDefined();
    await userEvent.click(screen.getByRole("checkbox", { name: /Setup mode/ }));
    await userEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(JSON.parse(String(calls[0]?.body))).toEqual({ skillsSetupMode: true });
  });

  it("shows until when it is on, restarts the 7 days and turns it off", async () => {
    const calls = stubApi({ "PUT /v1/site/settings": [200, { skillsSetupMode: true }] });
    const onSaved = vi.fn();
    render(<SetupModeForm on until="2026-12-19T10:00:00Z" onSaved={onSaved} />);
    expect(screen.getByText(/Setup mode is on until/)).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Restart the 7 days" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(calls[0]?.body))).toEqual({ skillsSetupMode: true });
    await userEvent.click(screen.getByRole("checkbox", { name: /Setup mode/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save Setup mode" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(calls[1]?.body))).toEqual({ skillsSetupMode: false });
  });
});
