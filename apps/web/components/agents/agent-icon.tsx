"use client";

import { Bot, type LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";
import { TOOLTIP_DELAY_MS } from "../shell/icon-action";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { AGENT_ICONS } from "../admin/team/agent-builder/agent-icons";

/**
 * How an agent's stored `icon` is drawn (KOBE-901, shared by the builder, the composer chip and
 * the Steering panel): a name from the icon set is its glyph, an older emoji stays text, and
 * anything else (no icon, an unknown name) is the default agent glyph.
 */
export type AgentIconResolution =
  | { readonly kind: "glyph"; readonly Icon: LucideIcon }
  | { readonly kind: "text"; readonly text: string };

/** The glyph shown for an agent without a usable icon. */
export const DEFAULT_AGENT_ICON: LucideIcon = Bot;

// Icon-set names are plain ASCII (`chart-bar`); a stored emoji never is.
const ASCII_ONLY = /^[\x20-\x7e]*$/u;

export function resolveAgentIcon(icon: string | null | undefined): AgentIconResolution {
  const value = icon?.trim() ?? "";
  const Icon = AGENT_ICONS.get(value);
  if (Icon) return { kind: "glyph", Icon };
  if (ASCII_ONLY.test(value)) return { kind: "glyph", Icon: DEFAULT_AGENT_ICON };
  return { kind: "text", text: value };
}

/**
 * The builder's view of the chosen icon (KOBE-476): its glyph, or a stored emoji / unknown name as
 * text so the author sees exactly what is stored; nothing for no icon.
 */
export function AgentIconGlyph({
  name,
  className,
}: {
  readonly name: string;
  readonly className?: string;
}) {
  const Icon = AGENT_ICONS.get(name);
  if (Icon) return <Icon aria-hidden="true" className={cn("size-4", className)} />;
  return name === "" ? null : (
    <span aria-hidden="true" className={className}>
      {name}
    </span>
  );
}

/** The agent's icon as resolved by {@link resolveAgentIcon}; decorative (the caller names it). */
export function AgentIcon({
  icon,
  className,
}: {
  readonly icon: string | null | undefined;
  readonly className?: string;
}) {
  const shown = resolveAgentIcon(icon);
  if (shown.kind === "glyph") {
    return <shown.Icon aria-hidden="true" className={cn("size-4 shrink-0", className)} />;
  }
  return (
    <span aria-hidden="true" className={cn("leading-none", className)}>
      {shown.text}
    </span>
  );
}

/**
 * The agent as a round icon-only badge (KOBE-901): the composer chip and the Steering panel. The
 * agent's name is its accessible name and its tooltip (hover and keyboard focus).
 */
export function AgentIconBadge({
  icon,
  name,
  className,
  ...props
}: Omit<ComponentProps<"span">, "children" | "role" | "aria-label"> & {
  readonly icon: string | null | undefined;
  readonly name: string;
}) {
  return (
    <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            {...props}
            role="img"
            aria-label={name}
            tabIndex={0}
            data-kaiju-agent-icon
            className={cn(
              "text-foreground focus-visible:ring-ring/50 inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full border text-sm outline-none focus-visible:ring-2",
              className,
            )}
          >
            <AgentIcon icon={icon} />
          </span>
        </TooltipTrigger>
        <TooltipContent>{name}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
