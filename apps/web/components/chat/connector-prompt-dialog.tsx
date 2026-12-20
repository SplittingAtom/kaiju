"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Dialog } from "radix-ui";
import {
  argumentLabel,
  completeConnectorPrompt,
  expandConnectorPrompt,
  promptLabel,
  type ConnectorPrompt,
  type ConnectorPromptArgument,
} from "../../lib/chat/connector-prompts";
import { Button } from "../ui/button";
import { chatPortalContainer } from "../ui/chat-portal";

/** How long typing pauses before the connector is asked for suggestions. */
export const SUGGEST_DELAY_MS = 250;
const VALUE_MAX = 4096;

/**
 * A connector prompt's form (KOBE-988, MCP-6), opened from the `/` menu: one field per argument
 * with the connector's suggestions (`completion/complete`, asked through Kaiju after a pause), and
 * **Insert into message**, which asks Kaiju for the prompt's text and puts it in the composer.
 * Nothing is sent: the member reads (and may edit) the text and sends it as their own message.
 */
export function ConnectorPromptDialog({
  teamId,
  prompt,
  onOpenChange,
  onInsert,
  returnFocus,
}: {
  readonly teamId: string;
  /** The prompt being filled in; null: closed. */
  readonly prompt: ConnectorPrompt | null;
  readonly onOpenChange: (open: boolean) => void;
  /** Puts the expanded text in the composer. */
  readonly onInsert: (text: string) => void;
  readonly returnFocus?: (() => HTMLElement | null) | undefined;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = prompt === null ? "" : `${prompt.connectorId}:${prompt.name}`;
  useEffect(() => {
    setValues({});
    setError(null);
    setPending(false);
  }, [key]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending || prompt === null) return;
    setPending(true);
    setError(null);
    const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ""));
    const res = await expandConnectorPrompt(teamId, prompt, filled);
    setPending(false);
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    onInsert(res.data.text);
    onOpenChange(false);
  }

  return (
    <Dialog.Root open={prompt !== null} onOpenChange={onOpenChange}>
      <Dialog.Portal container={chatPortalContainer()}>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" data-kaiju-portal />
        {prompt !== null && (
          <Dialog.Content
            className="bg-background text-foreground fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100vh-2rem)] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 gap-3 overflow-y-auto rounded-lg border p-5 shadow-lg"
            data-kaiju-connector-prompt-dialog
            data-kaiju-portal
            onCloseAutoFocus={(e) => {
              const target = returnFocus?.();
              if (!target) return;
              e.preventDefault();
              target.focus();
            }}
          >
            <Dialog.Title className="m-0 text-base font-semibold">
              {promptLabel(prompt)}
            </Dialog.Title>
            <Dialog.Description className="text-muted-foreground m-0 text-sm">
              {prompt.description ? `${prompt.description} ` : ""}A prompt from{" "}
              {prompt.connectorName}. Kaiju puts its text in your message box; nothing is sent until
              you send it.
            </Dialog.Description>
            <form onSubmit={(e) => void submit(e)} className="grid gap-3">
              {prompt.arguments.map((arg) => (
                <PromptField
                  key={arg.name}
                  teamId={teamId}
                  prompt={prompt}
                  arg={arg}
                  values={values}
                  disabled={pending}
                  onChange={(value) => setValues((v) => ({ ...v, [arg.name]: value }))}
                />
              ))}
              {error !== null && (
                <p role="alert" className="text-destructive m-0 text-sm">
                  {error}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <Dialog.Close asChild>
                  <Button type="button" variant="outline">
                    Cancel
                  </Button>
                </Dialog.Close>
                <Button type="submit" disabled={pending}>
                  {pending ? "Getting the text…" : "Insert into message"}
                </Button>
              </div>
            </form>
          </Dialog.Content>
        )}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** One argument's field with the connector's suggestions as a datalist. */
function PromptField({
  teamId,
  prompt,
  arg,
  values,
  disabled,
  onChange,
}: {
  readonly teamId: string;
  readonly prompt: ConnectorPrompt;
  readonly arg: ConnectorPromptArgument;
  readonly values: Readonly<Record<string, string>>;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  const listId = `${id}-suggestions`;
  const hintId = `${id}-hint`;
  const [suggestions, setSuggestions] = useState<readonly string[]>([]);
  const value = values[arg.name] ?? "";
  // The other fields, as the connector's completion context.
  const others = useRef(values);
  useEffect(() => {
    others.current = values;
  }, [values]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const context = Object.fromEntries(
        Object.entries(others.current).filter(([k, v]) => k !== arg.name && v.trim() !== ""),
      );
      void completeConnectorPrompt(
        teamId,
        prompt,
        { name: arg.name, value },
        context,
        controller.signal,
      ).then((res) => {
        if (!controller.signal.aborted) setSuggestions(res.ok ? res.data.values : []);
      });
    }, SUGGEST_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [teamId, prompt, arg.name, value]);

  return (
    <div className="grid gap-1 text-sm">
      <label htmlFor={id}>
        {argumentLabel(arg)}
        {arg.required ? " (required)" : " (optional)"}
      </label>
      <input
        id={id}
        type="text"
        list={listId}
        value={value}
        required={arg.required}
        maxLength={VALUE_MAX}
        disabled={disabled}
        autoComplete="off"
        aria-describedby={arg.description ? hintId : undefined}
        onChange={(e) => onChange(e.target.value)}
        className="border-input rounded-md border px-3 py-2"
        data-kaiju-prompt-argument={arg.name}
      />
      {arg.description && (
        <span id={hintId} className="text-muted-foreground text-xs">
          {arg.description}
        </span>
      )}
      <datalist id={listId} data-kaiju-prompt-suggestions={arg.name}>
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  );
}
