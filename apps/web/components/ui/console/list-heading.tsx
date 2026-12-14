"use client";

import { PlusIcon } from "lucide-react";
import { useId, type ComponentProps, type ReactNode, type Ref } from "react";
import { cn } from "../../../lib/utils";
import { Button } from "./button";
import { EmptyState } from "./empty-state";
import { FOCUS_RING } from "./focus";
import { IconButton } from "./icon-button";

type Level = 2 | 3 | 4;
const HEADING = { 2: "h2", 3: "h3", 4: "h4" } as const;

/** "Providers (4)": the heading and the visible count (none while the list loads). */
export function listTitle(title: string, count: number | string | null | undefined): string {
  return count === null || count === undefined ? title : `${title} (${count})`;
}

/**
 * A list's heading (KOBE-997, LP-A): its name with the number of items ("Providers (4)") and a +
 * icon button ("Add a provider") that opens the create panel. The heading takes focus from code
 * (tabIndex -1), so a page can move focus to it after a removal empties the list. Leave `onAdd`
 * out when the person may not create here.
 */
export function ListHeading({
  id,
  title,
  count,
  level = 2,
  addLabel,
  onAdd,
  addExpanded,
  addRef,
  addDisabled,
  addDescription,
  description,
  actions,
  className,
}: {
  /** The heading's id (focus target, `aria-labelledby` of its section). */
  readonly id: string;
  readonly title: string;
  /** The items on the list ("50+" for a paged list with more), or null while it loads. */
  readonly count?: number | string | null | undefined;
  readonly level?: Level | undefined;
  /** The + button's name and tooltip ("Add a provider"). */
  readonly addLabel?: string | undefined;
  /** Gets the pressed + (`event.currentTarget`), for `useEntityPanel().create(opener)`. */
  readonly onAdd?: ((opener: HTMLElement) => void) | undefined;
  /** For a + that shows a form in place rather than a panel: its `aria-expanded`. */
  readonly addExpanded?: boolean | undefined;
  /** The + button, so the panel can give focus back to it. */
  readonly addRef?: Ref<HTMLButtonElement> | undefined;
  readonly addDisabled?: boolean | undefined;
  /** Why the + is unavailable ("Add a provider first"): its tooltip's second line. */
  readonly addDescription?: string | undefined;
  readonly description?: ReactNode;
  /** More heading actions beside the + (a filter, a refresh). */
  readonly actions?: ReactNode;
  readonly className?: string | undefined;
}) {
  const Heading = HEADING[level];
  return (
    <div
      data-slot="console-list-heading"
      className={cn("mb-3 flex flex-wrap items-end justify-between gap-2", className)}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <Heading
            id={id}
            tabIndex={-1}
            className={cn(
              "m-0 leading-snug font-semibold focus:outline-none",
              level === 2 ? "text-xl" : "text-lg",
            )}
          >
            {listTitle(title, count)}
          </Heading>
          {onAdd && addLabel && (
            <IconButton
              ref={addRef}
              icon={PlusIcon}
              label={addLabel}
              size="md"
              data-list-add=""
              disabled={addDisabled}
              description={addDescription}
              {...(addExpanded === undefined ? {} : { "aria-expanded": addExpanded })}
              onClick={(e) => onAdd(e.currentTarget)}
            />
          )}
        </div>
        {description && <p className="m-0 mt-1 text-sm text-console-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/**
 * A list as a `section` landmark named by its `ListHeading` (props as there), with the list (or
 * its empty state) below.
 */
export function ListSection({
  id,
  className,
  children,
  ...heading
}: Omit<Parameters<typeof ListHeading>[0], "className"> & {
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const generated = useId();
  const headingId = id || generated;
  return (
    <section
      data-slot="console-list-section"
      aria-labelledby={headingId}
      className={cn("mt-6", className)}
    >
      <ListHeading id={headingId} {...heading} />
      {children}
    </section>
  );
}

/**
 * An empty list (LP-3): what is missing ("No providers yet.") and a labelled button that opens
 * the create panel, beside the heading's +.
 */
export function ListEmpty({
  title,
  addLabel,
  onAdd,
  children,
}: {
  readonly title: ReactNode;
  /** The button's text ("Add a provider"); leave it and `onAdd` out when the person may not create. */
  readonly addLabel?: string | undefined;
  /** Gets the pressed button (`event.currentTarget`), for `useEntityPanel().create(opener)`. */
  readonly onAdd?: ((opener: HTMLElement) => void) | undefined;
  readonly children?: ReactNode;
}) {
  return (
    <EmptyState
      title={title}
      action={
        onAdd && addLabel ? (
          <Button variant="primary" onClick={(e) => onAdd(e.currentTarget)}>
            <PlusIcon aria-hidden />
            {addLabel}
          </Button>
        ) : undefined
      }
    >
      {children}
    </EmptyState>
  );
}

/**
 * An item's name in its row, as a button that opens its details in the side panel (LP-5); it
 * reads as a link (accent, underline on hover), and its name is the item's.
 */
export function RowName({ className, ...props }: Omit<ComponentProps<"button">, "type">) {
  return (
    <button
      type="button"
      data-slot="console-row-name"
      className={cn(
        "m-0 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left font-[inherit] font-semibold break-words text-console-accent underline-offset-2 hover:underline",
        FOCUS_RING,
        className,
      )}
      {...props}
    />
  );
}
