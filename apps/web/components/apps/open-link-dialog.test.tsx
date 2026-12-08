// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OPEN_ARM_MS, OpenLinkDialog } from "./open-link-dialog";

/** KOBE-656 review: the link question's arming delay and where focus goes after it. */
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness({ onAnswer }: { readonly onAnswer: (open: boolean) => void }) {
  const [ask, setAsk] = useState<{ appTitle: string; host: string } | null>(null);
  return (
    <>
      <button type="button" onClick={() => setAsk({ appTitle: "Picker", host: "x.example" })}>
        stand-in for the frame
      </button>
      <div tabIndex={-1} data-testid="card" />
      <OpenLinkDialog
        focusAfter={() => document.querySelector<HTMLElement>("[data-testid=card]")}
        ask={ask}
        onAnswer={(open) => {
          setAsk(null);
          onAnswer(open);
        }}
      />
    </>
  );
}

describe("OpenLinkDialog", () => {
  it(`keeps Open disabled for ${OPEN_ARM_MS} ms, with focus on Cancel (review 2)`, async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn();
    render(<OpenLinkDialog ask={{ appTitle: "Picker", host: "x.example" }} onAnswer={onAnswer} />);
    const open = screen.getByRole("button", { name: "Open" }) as HTMLButtonElement;
    expect(open.disabled).toBe(true);
    act(() => open.click());
    expect(onAnswer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    act(() => vi.advanceTimersByTime(OPEN_ARM_MS - 1));
    expect(open.disabled).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(open.disabled).toBe(false);
    act(() => open.click());
    expect(onAnswer).toHaveBeenCalledWith(true);
  });

  it("does not hand focus back to what had it before (the app's frame) on Cancel (review 1)", async () => {
    const onAnswer = vi.fn();
    render(<Harness onAnswer={onAnswer} />);
    const before = screen.getByRole("button", { name: "stand-in for the frame" });
    act(() => before.focus());
    await act(async () => before.click());
    // Every focus the frame gets after the question opens: it must get none, not even for a tick.
    const frameFocused = vi.fn();
    before.addEventListener("focus", frameFocused);
    await act(async () => screen.getByRole("button", { name: "Cancel" }).click());
    expect(onAnswer).toHaveBeenCalledWith(false);
    // Radix restores focus on close in a setTimeout(0) after the content unmounts (KOBE-935): wait
    // for it rather than asserting at whatever moment act() returns.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("card")));
    expect(frameFocused).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(before);
  });
});
