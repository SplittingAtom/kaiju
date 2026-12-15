"use client";

import { useEffect, useId, useState } from "react";
import {
  getPriceSuggestion,
  type CatalogModel,
  type CatalogPrices,
  type LongPromptPrices,
  type PriceSuggestionResult,
} from "../../../lib/admin/api/site/models";
import { Badge, Button, Checkbox, Field, FormRow, TextInput } from "../../ui/console";
import type { LimitsChoice } from "./model-limits";

/**
 * A catalog model's token prices (KOBE-43 columns, KOBE-977 editor): input, output, cache read
 * and cache write in US dollars per million tokens, and one optional long-prompt tier (MP-6).
 * Suggestions come from the models.dev list (bundled, or refreshed by a Site admin): on a new
 * model they prefill the empty fields, on an edit a button applies them; nothing changes until
 * the admin saves (MP-2). A model without input and output prices is unpriced (MP-4).
 */

/** The server's bounds (`MAX_USD_PER_MTOK`, `LONG_PROMPT_TOKENS_RANGE`). */
const MAX_PRICE = 10_000;
const THRESHOLD_RANGE = [1_024, 10_000_000] as const;

const text = (n: number | null | undefined) => (n == null ? "" : String(n));
const parsed = (v: string): number | null => (v.trim() === "" ? null : Number(v));
const money = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
const tokens = (n: number) => n.toLocaleString("en-US");

interface PriceStrings {
  readonly input: string;
  readonly output: string;
  readonly cacheRead: string;
  readonly cacheWrite: string;
}
const EMPTY: PriceStrings = { input: "", output: "", cacheRead: "", cacheWrite: "" };

export interface PricesChoice {
  readonly base: PriceStrings;
  readonly long: boolean;
  readonly threshold: string;
  readonly tier: PriceStrings;
  readonly setBase: (field: keyof PriceStrings, v: string) => void;
  readonly setLong: (v: boolean) => void;
  readonly setThreshold: (v: string) => void;
  readonly setTier: (field: keyof PriceStrings, v: string) => void;
  /** Fills every price field from a suggestion. */
  readonly apply: (s: CatalogPrices) => void;
  /** No price field holds a value (a suggestion may prefill them). */
  readonly empty: boolean;
  readonly reset: () => void;
}

function stringsOf(p: {
  readonly inputUsdPerMtok?: number | null | undefined;
  readonly outputUsdPerMtok?: number | null | undefined;
  readonly cacheReadUsdPerMtok?: number | null | undefined;
  readonly cacheWriteUsdPerMtok?: number | null | undefined;
}): PriceStrings {
  return {
    input: text(p.inputUsdPerMtok),
    output: text(p.outputUsdPerMtok),
    cacheRead: text(p.cacheReadUsdPerMtok),
    cacheWrite: text(p.cacheWriteUsdPerMtok),
  };
}

export function usePricesChoice(model?: CatalogModel): PricesChoice {
  const initial = {
    base: model ? stringsOf(model) : EMPTY,
    long: model?.longPrompt != null,
    threshold: text(model?.longPrompt?.thresholdTokens),
    tier: model?.longPrompt ? stringsOf(model.longPrompt) : EMPTY,
  };
  const [base, setBaseState] = useState(initial.base);
  const [long, setLong] = useState(initial.long);
  const [threshold, setThreshold] = useState(initial.threshold);
  const [tier, setTierState] = useState(initial.tier);
  const allEmpty = [...Object.values(base), ...Object.values(tier), threshold].every(
    (v) => v.trim() === "",
  );
  return {
    base,
    long,
    threshold,
    tier,
    setBase: (field, v) => setBaseState((b) => ({ ...b, [field]: v })),
    setLong,
    setThreshold,
    setTier: (field, v) => setTierState((t) => ({ ...t, [field]: v })),
    apply: (s) => {
      setBaseState(stringsOf(s));
      setLong(s.longPrompt != null);
      setThreshold(text(s.longPrompt?.thresholdTokens));
      setTierState(s.longPrompt ? stringsOf(s.longPrompt) : EMPTY);
    },
    empty: allEmpty,
    reset: () => {
      setBaseState(initial.base);
      setLong(initial.long);
      setThreshold(initial.threshold);
      setTierState(initial.tier);
    },
  };
}

function tierOf(choice: PricesChoice): LongPromptPrices | null {
  const threshold = parsed(choice.threshold);
  const input = parsed(choice.tier.input);
  const output = parsed(choice.tier.output);
  if (!choice.long || threshold === null || input === null || output === null) return null;
  return {
    thresholdTokens: threshold,
    inputUsdPerMtok: input,
    outputUsdPerMtok: output,
    cacheReadUsdPerMtok: parsed(choice.tier.cacheRead),
    cacheWriteUsdPerMtok: parsed(choice.tier.cacheWrite),
  };
}

const sameTier = (a: LongPromptPrices | null, b: LongPromptPrices | null) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * What changed against `model` (an edit: null clears a price), or every price set (a new model:
 * empty fields are left out).
 */
export function pricesChange(choice: PricesChoice, model?: CatalogModel): CatalogPrices {
  const next = {
    inputUsdPerMtok: parsed(choice.base.input),
    outputUsdPerMtok: parsed(choice.base.output),
    cacheReadUsdPerMtok: parsed(choice.base.cacheRead),
    cacheWriteUsdPerMtok: parsed(choice.base.cacheWrite),
  };
  const tier = tierOf(choice);
  if (!model) {
    return {
      ...Object.fromEntries(Object.entries(next).filter(([, v]) => v !== null)),
      ...(tier ? { longPrompt: tier } : {}),
    };
  }
  const before = {
    inputUsdPerMtok: model.inputUsdPerMtok ?? null,
    outputUsdPerMtok: model.outputUsdPerMtok ?? null,
    cacheReadUsdPerMtok: model.cacheReadUsdPerMtok ?? null,
    cacheWriteUsdPerMtok: model.cacheWriteUsdPerMtok ?? null,
  };
  const changed = Object.fromEntries(
    (Object.keys(next) as (keyof typeof next)[])
      .filter((k) => next[k] !== before[k])
      .map((k) => [k, next[k]]),
  );
  return {
    ...changed,
    ...(sameTier(tier, model.longPrompt ?? null) ? {} : { longPrompt: tier }),
  };
}

/** The model has input and output prices; without them its calls cost $0 (MP-4). */
export const isPriced = (m: CatalogModel) =>
  m.inputUsdPerMtok != null && m.outputUsdPerMtok != null;

/** The table cell: the prices, or an "Unpriced" badge. */
export function PricesCell({ model: m }: { readonly model: CatalogModel }) {
  if (!isPriced(m)) {
    return (
      <Badge tone="attention" title="Calls cost $0 and dollar budgets don't cap this model">
        Unpriced
      </Badge>
    );
  }
  const long = m.longPrompt;
  return (
    <>
      {money(m.inputUsdPerMtok ?? 0)} in · {money(m.outputUsdPerMtok ?? 0)} out
      {m.cacheReadUsdPerMtok != null && <> · {money(m.cacheReadUsdPerMtok)} cache read</>}
      {long && (
        <>
          <br />
          <span className="text-sm text-console-muted">
            Over {tokens(long.thresholdTokens)} tokens: {money(long.inputUsdPerMtok)} in ·{" "}
            {money(long.outputUsdPerMtok)} out
          </span>
        </>
      )}
    </>
  );
}

function PriceInput({
  label,
  value,
  onChange,
  describedBy,
  placeholder,
  required = false,
}: {
  readonly required?: boolean;
  readonly label: string;
  readonly value: string;
  readonly onChange: (v: string) => void;
  readonly describedBy: string;
  readonly placeholder?: string;
}) {
  return (
    <Field label={label}>
      <TextInput
        type="number"
        inputMode="decimal"
        className="w-36"
        min={0}
        max={MAX_PRICE}
        step="any"
        required={required}
        placeholder={placeholder}
        aria-describedby={describedBy}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

type SuggestionState =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "ready"; readonly result: PriceSuggestionResult }
  | { readonly status: "error" };

/** Asks the server what models.dev lists for the provider's model (after typing settles). */
function useSuggestion(providerId: string, model: string): SuggestionState {
  const [state, setState] = useState<SuggestionState>({ status: "idle" });
  useEffect(() => {
    if (providerId === "" || model.trim() === "") {
      setState({ status: "idle" });
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      setState({ status: "loading" });
      void getPriceSuggestion(providerId, model.trim()).then((res) => {
        if (current) setState(res.ok ? { status: "ready", result: res.data } : { status: "error" });
      });
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [providerId, model]);
  return state;
}

function suggestionText(s: SuggestionState): string {
  if (s.status === "error") return "Suggested prices are unavailable right now.";
  if (s.status !== "ready") return s.status === "loading" ? "Looking up models.dev prices…" : "";
  const { suggestion, list } = s.result;
  const when = new Date(list.fetchedAt).toLocaleDateString("en-GB", { dateStyle: "medium" });
  const from = `the ${list.kind === "refreshed" ? "refreshed" : "bundled"} models.dev list of ${when}`;
  if (!suggestion || suggestion.inputUsdPerMtok === null || suggestion.outputUsdPerMtok === null) {
    return `No published price for this model in ${from}: set one, or leave it unpriced.`;
  }
  return `${from[0]?.toUpperCase()}${from.slice(1)} lists ${money(suggestion.inputUsdPerMtok)} input and ${money(suggestion.outputUsdPerMtok)} output per million tokens${suggestion.longPrompt ? `, more above ${tokens(suggestion.longPrompt.thresholdTokens)} prompt tokens` : ""}.`;
}

export function PricesFields({
  choice,
  providerId,
  model,
  limits,
  prefill,
}: {
  readonly choice: PricesChoice;
  readonly providerId: string;
  readonly model: string;
  /** Empty limit fields take the suggestion's context window and output limit too. */
  readonly limits?: LimitsChoice;
  /** A new model: a suggestion fills the price fields while they are all empty. */
  readonly prefill: boolean;
}) {
  const id = useId();
  const suggestion = useSuggestion(providerId, model);
  const [prefilled, setPrefilled] = useState(false);
  const s = suggestion.status === "ready" ? suggestion.result.suggestion : null;
  const usable = s !== null && s.inputUsdPerMtok !== null && s.outputUsdPerMtok !== null;

  function use() {
    if (!s) return;
    choice.apply(s);
    if (limits) {
      if (limits.contextWindow === "" && s.contextWindow !== null) {
        limits.setContextWindow(String(s.contextWindow));
      }
      if (limits.maxOutput === "" && s.maxOutputTokens !== null) {
        limits.setMaxOutput(String(s.maxOutputTokens));
      }
    }
  }

  useEffect(() => {
    if (prefill && usable && choice.empty) {
      use();
      setPrefilled(true);
    }
    // Prefill once per suggestion; the admin's own edits are never overwritten.
  }, [s]);

  const help = `${id}-prices`;
  return (
    <fieldset className="m-0 mb-3 border-0 p-0">
      <legend className="mb-1 font-medium">Prices (US dollars per million tokens, optional)</legend>
      <FormRow className="mt-0">
        <PriceInput
          label="Input"
          value={choice.base.input}
          onChange={(v) => choice.setBase("input", v)}
          describedBy={help}
        />
        <PriceInput
          label="Output"
          value={choice.base.output}
          onChange={(v) => choice.setBase("output", v)}
          describedBy={help}
        />
        <PriceInput
          label="Cache read"
          value={choice.base.cacheRead}
          onChange={(v) => choice.setBase("cacheRead", v)}
          describedBy={help}
          placeholder="Input price"
        />
        <PriceInput
          label="Cache write"
          value={choice.base.cacheWrite}
          onChange={(v) => choice.setBase("cacheWrite", v)}
          describedBy={help}
          placeholder="Input price"
        />
      </FormRow>
      <p id={help} className="m-0 mb-2 text-sm text-console-muted">
        Set input and output together, or neither. An unpriced model&apos;s calls cost $0: tokens
        are still counted, but dollar budgets don&apos;t cap it. Empty cache prices use the input
        price; empty long-prompt cache prices use the cache price raised in the same proportion as
        the input price. A price change applies from the moment you save; past spend keeps its
        price.
      </p>
      <p role="status" className="m-0 mb-2 text-sm">
        {prefilled && usable ? "Prefilled from models.dev: check the prices, then save. " : ""}
        {suggestionText(suggestion)}
      </p>
      {usable && (
        <Button size="sm" className="mb-3" onClick={use}>
          Use suggested prices
        </Button>
      )}
      <Checkbox
        label="Charge more for long prompts."
        hint="Some providers charge every token of a call at higher prices once its prompt (input plus cached tokens) passes a size."
        checked={choice.long}
        onChange={(e) => choice.setLong(e.target.checked)}
      />
      {choice.long && (
        <FormRow className="mt-2">
          <Field label="Above (prompt tokens)">
            <TextInput
              type="number"
              inputMode="numeric"
              className="w-40"
              required
              min={THRESHOLD_RANGE[0]}
              max={THRESHOLD_RANGE[1]}
              step={1}
              placeholder="200000"
              value={choice.threshold}
              onChange={(e) => choice.setThreshold(e.target.value)}
            />
          </Field>
          <PriceInput
            required
            label="Long input"
            value={choice.tier.input}
            onChange={(v) => choice.setTier("input", v)}
            describedBy={help}
          />
          <PriceInput
            required
            label="Long output"
            value={choice.tier.output}
            onChange={(v) => choice.setTier("output", v)}
            describedBy={help}
          />
          <PriceInput
            label="Long cache read"
            value={choice.tier.cacheRead}
            onChange={(v) => choice.setTier("cacheRead", v)}
            describedBy={help}
            placeholder="Scaled cache price"
          />
          <PriceInput
            label="Long cache write"
            value={choice.tier.cacheWrite}
            onChange={(v) => choice.setTier("cacheWrite", v)}
            describedBy={help}
            placeholder="Scaled cache price"
          />
        </FormRow>
      )}
    </fieldset>
  );
}
