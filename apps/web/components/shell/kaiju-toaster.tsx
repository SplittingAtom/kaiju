"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Toaster } from "sonner";
import { bindToastKeyboard, onToastShown } from "../../lib/ui/toast";
import { toastPlacement, TOAST_GAP_PX, type ToastPlacement } from "../../lib/ui/toast-placement";
import { useShellBand } from "./shell-band";
import "./kaiju-toaster.css";

/** The conversation column (`conversation-column.tsx`) and the composer panels in it. */
const COLUMN = "#kaiju-chat-main";
const COMPOSER = "[data-kaiju-composer-panel]";

function measure(phone: boolean): ToastPlacement {
  const main = document.querySelector<HTMLElement>(COLUMN);
  const box = main && !main.hidden ? main.getBoundingClientRect() : null;
  const tops = main
    ? [...main.querySelectorAll<HTMLElement>(COMPOSER)]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.height > 0)
        .map((r) => r.top)
    : [];
  return toastPlacement({
    phone,
    viewportHeight: window.innerHeight,
    column: box && box.width > 0 ? { left: box.left, width: box.width } : null,
    composerTop: tops.length > 0 ? Math.min(...tops) : null,
  });
}

/**
 * The app's one toaster (KOBE-1115): sonner, unstyled, showing what `lib/ui/toast.ts` sends.
 * TS-2: bottom centre of the conversation column just above the composer, top centre on a phone;
 * TS-4: three visible, a collapsed stack that expands on hover or keyboard focus, older ones
 * queued. Sonner's one polite region (named Toasts) announces each toast once; Alt+T moves the
 * focus to the toasts (sonner's hotkey), focus in a toast holds it and Escape closes it
 * (`bindToastKeyboard`).
 * It places itself again whenever a toast is shown and when the column or the composer resize.
 */
export function KaijuToaster() {
  const band = useShellBand();
  const phone = band === "single";
  const [placement, setPlacement] = useState<ToastPlacement>(() => ({
    position: phone ? "top-center" : "bottom-center",
    offset: TOAST_GAP_PX,
  }));
  const place = useCallback(() => setPlacement(measure(phone)), [phone]);

  useEffect(() => bindToastKeyboard(document), []);

  useEffect(() => {
    place();
    const stop = onToastShown(place);
    window.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    const main = document.querySelector(COLUMN);
    if (observer && main) {
      observer.observe(main);
      for (const el of main.querySelectorAll(COMPOSER)) observer.observe(el);
    }
    return () => {
      stop();
      window.removeEventListener("resize", place);
      observer?.disconnect();
    };
  }, [place]);

  const style = {
    ...(placement.centerX === undefined ? {} : { left: `${placement.centerX}px` }),
    ...(placement.width === undefined ? {} : { "--width": `${placement.width}px` }),
  } as CSSProperties;
  return (
    <Toaster
      position={placement.position}
      offset={placement.offset}
      mobileOffset={{ top: TOAST_GAP_PX, left: TOAST_GAP_PX, right: TOAST_GAP_PX }}
      visibleToasts={3}
      gap={TOAST_GAP_PX}
      // Not "Notifications": that is the bell's panel; two regions of one name confuse a screen
      // reader's landmark list (KOBE-1151). Sonner adds its hotkey ("Toasts alt+T").
      containerAriaLabel="Toasts"
      className="kaiju-toaster"
      style={style}
      toastOptions={{ unstyled: true }}
    />
  );
}
