"use client";

import type { LucideIcon } from "lucide-react";
import { createContext, useContext, useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "../../../lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../tooltip";
import { FOCUS_RING } from "./focus";

/** As the shell's IconAction (CE13): a tooltip opens after 300 ms, then neighbours open at once. */
export const CONSOLE_TOOLTIP_DELAY_MS = 300;

const ProviderMounted = createContext(false);

/**
 * The one tooltip provider for a console page's icon buttons (KOBE-997, LP-A), mounted by the
 * console shell so neighbouring icons share Radix's skip-delay. An `IconButton` outside one (a
 * test, an embedded page) mounts its own.
 */
export function ConsoleIconProvider({ children }: { readonly children: ReactNode }) {
  return (
    <ProviderMounted.Provider value={true}>
      <TooltipProvider delayDuration={CONSOLE_TOOLTIP_DELAY_MS}>{children}</TooltipProvider>
    </ProviderMounted.Provider>
  );
}

const VARIANTS = {
  default: "text-console-fg hover:bg-console-panel",
  danger: "text-console-danger hover:bg-console-danger-bg",
} as const;

const SIZES = { sm: "size-7 [&_svg]:size-4", md: "size-8 [&_svg]:size-[1.125rem]" } as const;

interface OwnProps {
  /** The lucide icon; decorative (the label names the button). */
  readonly icon: LucideIcon;
  /**
   * The accessible name and the tooltip; names the item when the row matters ("Remove Ada",
   * LP-2), so a screen reader's list of buttons tells the rows apart.
   */
  readonly label: string;
  /** `danger` for removing, revoking and deleting (LP-2): the page still confirms. */
  readonly variant?: keyof typeof VARIANTS | undefined;
  readonly size?: keyof typeof SIZES | undefined;
  /**
   * Something waits behind this action (CR-1: tools to review, a missing site key): an attention
   * dot, and this text joins the accessible name and the tooltip ("Review tools, 2 awaiting").
   */
  readonly attention?: string | undefined;
  /** A second tooltip line (why it is unavailable); also the accessible description. */
  readonly description?: string | undefined;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
}

export type IconButtonProps = OwnProps &
  Omit<ComponentProps<"button">, keyof OwnProps | "aria-label" | "children">;

/**
 * A console row or heading action as an icon (KOBE-997, LP-2): a lucide icon in a square button
 * with a Radix tooltip (on hover and on keyboard focus) that repeats its accessible name. A
 * disabled button stays focusable and hoverable (`aria-disabled`, the click swallowed), so its
 * tooltip still says what it is. The shell's `IconAction` is the chat's equivalent, bound to the
 * command registry; this one takes any icon and label.
 */
export function IconButton({
  icon: Icon,
  label,
  variant = "default",
  size = "sm",
  attention,
  description,
  side = "top",
  disabled,
  className,
  onClick,
  type = "button",
  ...rest
}: IconButtonProps) {
  const descriptionId = useId();
  const mounted = useContext(ProviderMounted);
  const name = attention ? `${label}, ${attention}` : label;
  const inert = disabled === true || rest["aria-disabled"] === true;
  const describedBy = [rest["aria-describedby"], description ? descriptionId : undefined]
    .filter(Boolean)
    .join(" ");
  const tip = (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type={type}
          {...rest}
          aria-label={name}
          {...(describedBy ? { "aria-describedby": describedBy } : {})}
          {...(inert ? { "aria-disabled": true } : {})}
          data-slot="console-icon-button"
          data-variant={variant}
          className={cn(
            "relative m-0 box-border inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent bg-transparent p-0 font-[inherit] transition-colors [&_svg]:shrink-0",
            "aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
            VARIANTS[variant],
            SIZES[size],
            FOCUS_RING,
            className,
          )}
          onClick={(e) => {
            if (inert) {
              e.preventDefault();
              return;
            }
            onClick?.(e);
          }}
        >
          <Icon aria-hidden />
          {attention && (
            <span
              data-attention=""
              aria-hidden="true"
              className="absolute top-0.5 right-0.5 size-2 rounded-full bg-status-attention ring-2 ring-console-bg"
            />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side={side}>
        {name}
        {description && <span className="block opacity-80">{description}</span>}
      </TooltipContent>
    </Tooltip>
  );
  return (
    <>
      {mounted ? (
        tip
      ) : (
        <TooltipProvider delayDuration={CONSOLE_TOOLTIP_DELAY_MS}>{tip}</TooltipProvider>
      )}
      {description && (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      )}
    </>
  );
}

/** A row's icon actions, side by side (the last cell of a list's table). */
export function RowActions({ children, className }: ComponentProps<"div">) {
  return (
    <div data-slot="console-row-actions" className={cn("flex items-center gap-0.5", className)}>
      {children}
    </div>
  );
}
