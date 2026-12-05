"use client";

import type { ModelLogo } from "@kaiju/protocol";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Select } from "radix-ui";
import { useId } from "react";
import { chatPortalContainer } from "../ui/chat-portal";
import { ModelLogoIcon } from "../ui/model-logo";
import styles from "./chat.module.css";

/** One entry of the model listbox: its value (an alias, or "" to follow the default), name, logo. */
export interface ModelListboxOption {
  readonly value: string;
  readonly label: string;
  readonly logo: ModelLogo | undefined;
}

/**
 * Radix refuses an empty item value; "follow the team default" is `""` in the picker (and in
 * `/model`), so it travels under this stand-in inside the listbox only.
 */
const EMPTY = "__kaiju_follow_default__";
const toItem = (value: string) => (value === "" ? EMPTY : value);
const fromItem = (value: string) => (value === EMPTY ? "" : value);

/**
 * The composer's model chooser (KOBE-892; a native `<select>` before): a button with the
 * combobox role naming the chosen model with its logo, opening a listbox of the models with their
 * logos (Radix Select: arrow keys, Home/End, type-ahead, Enter or Space to choose, Escape to
 * close, focus back on the button). The logos are decorative; the button's accessible name is the
 * label and its text the chosen model. `data-value` carries the chosen value (for tests and
 * styling).
 */
export function ModelListbox({
  label,
  value,
  options,
  disabled = false,
  invalid = false,
  describedBy,
  title,
  compact = false,
  onChoose,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly ModelListboxOption[];
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly describedBy?: string | undefined;
  readonly title?: string | undefined;
  readonly compact?: boolean;
  readonly onChoose: (value: string) => void;
}) {
  // The chosen model is the button's description, so a screen reader announces it after the
  // label even where the combobox's own text is not read (KOBE-892 review LOW).
  const valueId = useId();
  const described = [valueId, describedBy].filter(Boolean).join(" ");
  return (
    <Select.Root
      value={toItem(value)}
      disabled={disabled}
      onValueChange={(v) => {
        const next = fromItem(v);
        if (next !== value) onChoose(next);
      }}
    >
      <Select.Trigger
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={described}
        title={title}
        data-value={value}
        className={
          compact ? `${styles.modelTrigger} ${styles.compactTrigger}` : styles.modelTrigger
        }
      >
        <span id={valueId}>
          <Select.Value />
        </span>
        <Select.Icon asChild>
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal container={chatPortalContainer()}>
        <Select.Content
          position="popper"
          side="top"
          align="start"
          sideOffset={4}
          className={styles.modelListbox}
        >
          <Select.Viewport>
            {options.map((o) => (
              <Select.Item
                key={o.value}
                value={toItem(o.value)}
                textValue={o.label}
                data-value={o.value}
                className={styles.modelOption}
              >
                <Select.ItemText>
                  <span className={styles.modelOptionText}>
                    <ModelLogoIcon logo={o.logo} />
                    <span className={styles.modelOptionName}>{o.label}</span>
                  </span>
                </Select.ItemText>
                <Select.ItemIndicator className={styles.modelOptionCheck}>
                  <CheckIcon aria-hidden className="size-3.5" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
