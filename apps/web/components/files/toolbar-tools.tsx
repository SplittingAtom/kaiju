"use client";

/**
 * The controls of the file toolbar (KOBE-970): icon buttons with a tooltip (name, shortcut and,
 * when disabled, why), compact dropdowns, a segmented switch, read-only text and a viewer's own
 * control; each as it sits in the row, as a bare face for measuring, and as a More menu entry.
 * Styled from theme tokens only, so every preset and dark mode apply.
 */
import { CheckIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useId, type ReactNode } from "react";
import { ariaKeyShortcuts, formatShortcut } from "../../lib/shell/commands";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import type {
  CustomToolStop,
  Tool,
  ToolbarAction,
  ToolbarChoice,
  ToolbarSegmented,
} from "../../lib/files/toolbar";
import { cn } from "../../lib/utils";
import { chatPortalContainer } from "../ui/chat-portal";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

export const TOOL =
  "relative inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-xs whitespace-nowrap text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/60 aria-pressed:bg-accent aria-pressed:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent motion-reduce:transition-none [&_svg]:size-4 [&_svg]:shrink-0";
const ICON_ONLY = "w-7 px-0";
const SEGMENTS = "inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md bg-muted p-0.5";
const SEGMENT =
  "inline-flex size-6 items-center justify-center rounded-[calc(var(--radius-md)-2px)] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm motion-reduce:transition-none [&_svg]:size-3.5";
export const MENU =
  "bg-popover text-popover-foreground z-50 min-w-44 rounded-lg border p-1 shadow-md";
export const MENU_ITEM =
  "hover:bg-accent focus:bg-accent data-[state=open]:bg-accent flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0";
const KBD = "ms-2 font-sans opacity-75";

/** The row's arrow keys and its one Tab stop (roving tabindex). */
export interface Stop {
  readonly tabIndex: number;
  onFocus(id: string): void;
}

const keyOf = (shortcut: string) => formatShortcut(shortcut, isMacPlatform());

function Tip({
  label,
  shortcut,
  reason,
  children,
}: {
  readonly label: string;
  readonly shortcut?: string | undefined;
  readonly reason?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {shortcut && <kbd className={KBD}>{keyOf(shortcut)}</kbd>}
        {reason && <span className="mt-1 block max-w-72 opacity-85">{reason}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

const actionName = (a: ToolbarAction) => a.text ?? a.label;

/** What an action shows: its icon (or name), the unsaved dot and the count badge. */
function ActionFace({ action }: { readonly action: ToolbarAction }) {
  const Icon = action.icon;
  return (
    <>
      {Icon ? (
        <Icon aria-hidden className={cn(action.busy && "animate-pulse")} />
      ) : (
        actionName(action)
      )}
      {action.count !== undefined && action.count > 0 && (
        <span
          aria-hidden
          className="bg-console-danger-bg text-console-danger rounded-full px-1 text-[10px] leading-4 font-semibold tabular-nums"
        >
          {action.count > 99 ? "99+" : action.count}
        </span>
      )}
      {action.dot && (
        <span
          aria-hidden
          data-kaiju-unsaved=""
          className="bg-primary ring-background absolute top-1 right-1 size-1.5 rounded-full ring-2"
        />
      )}
    </>
  );
}

const actionClass = (a: ToolbarAction) =>
  cn(
    TOOL,
    a.icon && !(a.count && a.count > 0) && ICON_ONLY,
    a.tone === "danger" && "text-destructive",
  );

function ActionControl({ action, stop }: { readonly action: ToolbarAction; readonly stop: Stop }) {
  const describe = useId();
  const reason = action.disabled ? action.reason : undefined;
  const name =
    action.count !== undefined && action.count > 0
      ? `${actionName(action)}: ${action.count}`
      : actionName(action);
  return (
    <>
      <Tip label={name} shortcut={action.shortcut} reason={reason}>
        <button
          type="button"
          data-kaiju-action={action.id}
          data-kaiju-tool={action.id}
          tabIndex={stop.tabIndex}
          aria-label={name}
          aria-disabled={action.disabled || undefined}
          aria-busy={action.busy || undefined}
          aria-pressed={action.pressed}
          aria-expanded={action.expanded}
          aria-keyshortcuts={action.shortcut ? ariaKeyShortcuts(action.shortcut) : undefined}
          aria-describedby={reason ? describe : undefined}
          className={actionClass(action)}
          onFocus={() => stop.onFocus(action.id)}
          onClick={() => {
            if (!action.disabled) action.onSelect();
          }}
        >
          <ActionFace action={action} />
        </button>
      </Tip>
      {reason && (
        <span id={describe} className="sr-only">
          {reason}
        </span>
      )}
    </>
  );
}

const chosen = (t: ToolbarChoice | ToolbarSegmented) =>
  t.options.find((o) => o.value === t.value) ?? t.options[0];

function ChoiceFace({ tool }: { readonly tool: ToolbarChoice }) {
  const option = chosen(tool);
  const Icon = option?.icon;
  return tool.face === "icon" && Icon ? (
    <Icon aria-hidden />
  ) : (
    <span className="tabular-nums">{option?.label}</span>
  );
}

function RadioEntries({ tool }: { readonly tool: ToolbarChoice }) {
  return (
    <DropdownMenu.RadioGroup value={tool.value} onValueChange={tool.onChoose}>
      {tool.options.map((o) => {
        const Icon = o.icon;
        return (
          <DropdownMenu.RadioItem
            key={o.value}
            value={o.value}
            title={o.hint}
            className={MENU_ITEM}
          >
            {Icon ? <Icon aria-hidden /> : <span className="size-4" aria-hidden />}
            <span className="flex-1">{o.label}</span>
            <DropdownMenu.ItemIndicator>
              <CheckIcon aria-hidden />
            </DropdownMenu.ItemIndicator>
          </DropdownMenu.RadioItem>
        );
      })}
    </DropdownMenu.RadioGroup>
  );
}

function ChoiceControl({ tool, stop }: { readonly tool: ToolbarChoice; readonly stop: Stop }) {
  const name = `${tool.label}: ${chosen(tool)?.label ?? ""}`;
  return (
    <DropdownMenu.Root modal={false}>
      <Tip label={name}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            data-kaiju-action={tool.id}
            data-kaiju-tool={tool.id}
            tabIndex={stop.tabIndex}
            aria-label={name}
            className={cn(TOOL, tool.face === "icon" && ICON_ONLY)}
            onFocus={() => stop.onFocus(tool.id)}
          >
            <ChoiceFace tool={tool} />
          </button>
        </DropdownMenu.Trigger>
      </Tip>
      <DropdownMenu.Portal container={chatPortalContainer()}>
        <DropdownMenu.Content
          data-kaiju-portal
          align="start"
          sideOffset={4}
          aria-label={tool.label}
          className={MENU}
        >
          <RadioEntries tool={tool} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function SegmentedControl({
  tool,
  stop,
}: {
  readonly tool: ToolbarSegmented;
  readonly stop: (id: string) => Stop;
}) {
  return (
    <span role="group" aria-label={tool.label} data-kaiju-mode={tool.value} className={SEGMENTS}>
      {tool.options.map((o) => {
        const id = `${tool.id}:${o.value}`;
        const Icon = o.icon;
        const s = stop(id);
        return (
          <Tip key={o.value} label={o.label} shortcut={undefined} reason={o.hint}>
            <button
              type="button"
              data-kaiju-tool={id}
              tabIndex={s.tabIndex}
              aria-label={o.label}
              aria-pressed={tool.value === o.value}
              className={SEGMENT}
              onFocus={() => s.onFocus(id)}
              onClick={() => tool.onChoose(o.value)}
            >
              {Icon ? <Icon aria-hidden /> : o.label}
            </button>
          </Tip>
        );
      })}
    </span>
  );
}

/** The row's focus stops a tool takes, in order. */
export function stopsOf(tool: Tool): readonly string[] {
  if (tool.kind === "text") return [];
  if (tool.kind === "segmented") return tool.options.map((o) => `${tool.id}:${o.value}`);
  return [tool.id];
}

/** A tool as it sits in the row. */
export function ToolControl({
  tool,
  stop,
}: {
  readonly tool: Tool;
  readonly stop: (id: string) => Stop;
}) {
  switch (tool.kind) {
    case "choice":
      return <ChoiceControl tool={tool} stop={stop(tool.id)} />;
    case "segmented":
      return <SegmentedControl tool={tool} stop={stop} />;
    case "text":
      return (
        <output
          aria-label={tool.label}
          className="text-muted-foreground inline-flex h-7 shrink-0 items-center px-1 text-xs tabular-nums"
        >
          {tool.text}
        </output>
      );
    case "custom": {
      const s = stop(tool.id);
      const custom: CustomToolStop = {
        tabIndex: s.tabIndex,
        "data-kaiju-tool": tool.id,
        onFocus: () => s.onFocus(tool.id),
      };
      return <>{tool.render(custom)}</>;
    }
    default:
      return <ActionControl action={tool} stop={stop(tool.id)} />;
  }
}

/** A foldable tool's bare look, in the hidden layer the fold measures (no name, no focus). */
export function ToolFace({ tool }: { readonly tool: Tool }) {
  switch (tool.kind) {
    case "choice":
      return (
        <span className={cn(TOOL, tool.face === "icon" && ICON_ONLY)}>
          <ChoiceFace tool={tool} />
        </span>
      );
    case "text":
      return (
        <span className="inline-flex h-7 shrink-0 items-center px-1 text-xs tabular-nums">
          {tool.text}
        </span>
      );
    case "segmented":
    case "custom":
      return null;
    default:
      return (
        <span className={actionClass(tool)}>
          <ActionFace action={tool} />
        </span>
      );
  }
}

/** Whether a folded tool has an entry in More (read-only text has none). */
export const hasMenuEntry = (tool: Tool) =>
  tool.kind === undefined || tool.kind === "action" || tool.kind === "choice";

/** A folded tool's entry in the More menu. */
export function MenuEntry({ tool }: { readonly tool: Tool }) {
  if (tool.kind === "choice") {
    const Icon = chosen(tool)?.icon;
    return (
      <DropdownMenu.Sub>
        <DropdownMenu.SubTrigger className={MENU_ITEM} data-kaiju-action={tool.id}>
          {Icon ? <Icon aria-hidden /> : <span className="size-4" aria-hidden />}
          <span className="flex-1">{tool.label}</span>
          <span className="text-muted-foreground text-xs">{chosen(tool)?.label}</span>
        </DropdownMenu.SubTrigger>
        <DropdownMenu.Portal container={chatPortalContainer()}>
          <DropdownMenu.SubContent data-kaiju-portal sideOffset={4} className={MENU}>
            <RadioEntries tool={tool} />
          </DropdownMenu.SubContent>
        </DropdownMenu.Portal>
      </DropdownMenu.Sub>
    );
  }
  if (tool.kind !== undefined && tool.kind !== "action") return null;
  const Icon = tool.icon;
  const name =
    tool.count !== undefined && tool.count > 0
      ? `${actionName(tool)} (${tool.count})`
      : actionName(tool);
  const reason = tool.disabled ? tool.reason : undefined;
  const face = (
    <>
      {Icon ? (
        <Icon aria-hidden className={tool.tone === "danger" ? "text-destructive" : ""} />
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span>{name}</span>
        {reason && <span className="text-muted-foreground max-w-60 text-xs">{reason}</span>}
      </span>
      {tool.shortcut && <kbd className="text-muted-foreground text-xs">{keyOf(tool.shortcut)}</kbd>}
    </>
  );
  // A disabled entry stays focusable (`aria-disabled`, not Radix's `disabled`) so its reason,
  // shown under its name, is reached by keyboard and screen readers; choosing it does nothing.
  const common = {
    className: cn(MENU_ITEM, tool.disabled && "cursor-not-allowed opacity-60"),
    "data-kaiju-action": tool.id,
    "aria-disabled": tool.disabled || undefined,
    onSelect: (e: Event) => {
      if (tool.disabled) e.preventDefault();
      else tool.onSelect();
    },
  };
  // A toggle (Pick) or a panel's opener (History, Page errors) keeps its state as a check.
  const state = tool.pressed ?? tool.expanded;
  return state === undefined ? (
    <DropdownMenu.Item {...common}>{face}</DropdownMenu.Item>
  ) : (
    <DropdownMenu.CheckboxItem {...common} checked={state}>
      {face}
    </DropdownMenu.CheckboxItem>
  );
}
