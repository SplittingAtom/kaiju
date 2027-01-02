"use client";

import { useId } from "react";
import { ChevronDownIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { RememberScope } from "@kaiju/protocol";
import type { RememberOptions } from "../../lib/chat/types";
import { visible } from "../../lib/security/visible";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { chatPortalContainer } from "../ui/chat-portal";
import { lifetime } from "./approval-remember";
import { NEVER, PLACE_KIND } from "./shared-files-approval";

const CONTENT = "bg-background text-foreground z-50 min-w-56 rounded-lg border p-1 shadow-md";
const ITEM =
  "hover:bg-muted focus:bg-muted flex cursor-pointer flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-sm outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50";

/** The menu's words for a remember scope (AC-4): the two the decision names, then the rest. */
export function allowLabel(scope: RememberScope, label: string): string {
  if (scope === "thread") return "Allow in this conversation";
  if (scope === "forever") return "Always allow";
  return `Allow ${label}`;
}

/**
 * The card's split Allow button (KOBE-1116, AC-4): the primary Allow answers this call once; its
 * menu offers only the remember choices the server says the team's limits allow for this tool
 * ("Allow in this conversation", "Always allow", …), each with the expiry the server would set,
 * and "Only this exact action" when the server gives an exact pattern. Deny is a separate button.
 * For a save of shared files the menu says which folder it covers and what is given up (KOBE-1212).
 * The server checks every choice again and signs the approval over the canonical input.
 */
export function AllowButton({
  variant,
  disabled,
  options,
  exact,
  exactForced,
  onAllow,
  onRemember,
  onExact,
}: {
  readonly variant: "default" | "destructive";
  readonly disabled: boolean;
  /** The remember choices, or undefined when this call can't be remembered. */
  readonly options: RememberOptions | undefined;
  readonly exact: boolean;
  readonly exactForced: boolean;
  onAllow(): void;
  onRemember(scope: RememberScope): void;
  onExact(next: boolean): void;
}) {
  const coversNote = useId();
  const primary = (
    <Button
      type="button"
      variant={variant}
      size="sm"
      onClick={onAllow}
      disabled={disabled}
      className={cn(options !== undefined && "rounded-e-none")}
    >
      Allow
    </Button>
  );
  if (options === undefined) return primary;
  return (
    <div className="inline-flex" role="group" aria-label="Allow choices">
      {primary}
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild disabled={disabled}>
          <Button
            type="button"
            variant={variant}
            size="sm"
            aria-label="More ways to allow"
            className="border-background/30 rounded-s-none border-s px-2"
          >
            <ChevronDownIcon aria-hidden />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={chatPortalContainer()}>
          <DropdownMenu.Content
            data-kaiju-portal
            align="end"
            sideOffset={4}
            className={cn(CONTENT, options.covers && "max-w-80")}
            aria-describedby={options.covers ? coversNote : undefined}
          >
            {options.covers && (
              <p id={coversNote} className="text-muted-foreground m-0 border-b px-2 py-1.5 text-xs">
                For as long as you pick, agents can save to the {PLACE_KIND[options.covers.kind]}{" "}
                <strong className="text-foreground">{visible(options.covers.name, NEVER)}</strong>{" "}
                without asking you, in runs that a message of yours starts. You give up seeing each
                change first: text in a file the agent reads could make it copy something there that
                others then read. It still asks for any other place, in Ask for every tool, while a
                scheduled or Auto run of yours goes, and to delete, rename or move.
              </p>
            )}
            {options.choices.map((c) => (
              <DropdownMenu.Item
                key={c.scope}
                className={ITEM}
                onSelect={() => onRemember(c.scope)}
              >
                <span>{allowLabel(c.scope, c.label)}</span>
                <span className="text-muted-foreground text-xs">
                  {lifetime(c.scope, c.expiresAt, options.timeZone)}
                </span>
              </DropdownMenu.Item>
            ))}
            {options.exact !== null && (
              <>
                <DropdownMenu.Separator className="bg-border my-1 h-px" />
                <DropdownMenu.CheckboxItem
                  className={cn(ITEM, "flex-row items-center")}
                  checked={exact}
                  disabled={exactForced}
                  onCheckedChange={(v) => onExact(v === true)}
                  onSelect={(e) => e.preventDefault()}
                >
                  <span aria-hidden className="w-4">
                    {exact ? "✓" : ""}
                  </span>
                  {options.exact.pinsAll ? "Only this exact action" : "Only this path"}
                  {exactForced ? " (your team allows only this)" : ""}
                </DropdownMenu.CheckboxItem>
              </>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
