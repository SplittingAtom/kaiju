"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  addCatalogModel,
  listProviderModels,
  refreshProviderModels,
  updateCatalogModel,
  type CatalogModel,
  type ModelCapability,
  type ModelProvider,
  type ProviderModels,
  type TokenDefaults,
} from "../../../lib/admin/api/site/models";
import { Button, Checkbox, Field, FormRow, Select, TextInput } from "../../ui/console";
import { ErrorNotice } from "../error-notice";
import type { Mutation } from "../use-resource";
import { ALIAS_PATTERN } from "./model-kinds";
import { LimitsFields, limitsChange, useLimitsChoice } from "./model-limits";
import { PricesFields, pricesChange, usePricesChoice } from "./model-prices";
import { ThinkingFields, thinkingChange, useThinkingChoice } from "./model-thinking";
import { AudioPriceField, audioPriceOf, isTranscription } from "./model-dictation";

/**
 * A catalog model's forms in the Models list's side panel (KOBE-997, LP-1): add one to the
 * catalog, or edit one (its alias can't be renamed).
 */
export function EditCatalogForm({
  model: m,
  providers,
  tokenDefaults,
  mutation,
  onSaved,
}: {
  readonly model: CatalogModel;
  readonly providers: readonly ModelProvider[];
  readonly tokenDefaults: TokenDefaults | undefined;
  readonly mutation: Mutation;
  readonly onSaved: () => void;
}) {
  const [label, setLabel] = useState(m.label ?? "");
  const [providerId, setProviderId] = useState(m.providerId);
  const [model, setModel] = useState(m.model);
  const images = useImageChoice(m.inputModalities.includes("image"));
  const limits = useLimitsChoice(m);
  const thinking = useThinkingChoice(m);
  const prices = usePricesChoice(m);
  const kind = providers.find((p) => p.id === providerId)?.kind;
  const transcription = isTranscription(m);
  const [audioPrice, setAudioPrice] = useState(
    m.usdPerAudioMinute == null ? "" : String(m.usdPerAudioMinute),
  );

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const nextLabel = label.trim() === "" ? null : label.trim();
    const nextAudio = audioPriceOf(audioPrice);
    const change = transcription
      ? {
          ...(nextLabel !== m.label ? { label: nextLabel } : {}),
          ...(providerId !== m.providerId ? { providerId } : {}),
          ...(model.trim() !== m.model ? { model: model.trim() } : {}),
          ...(nextAudio !== (m.usdPerAudioMinute ?? null) ? { usdPerAudioMinute: nextAudio } : {}),
        }
      : {
          ...(nextLabel !== m.label ? { label: nextLabel } : {}),
          ...(providerId !== m.providerId ? { providerId } : {}),
          ...(model.trim() !== m.model ? { model: model.trim() } : {}),
          ...(images.checked !== m.inputModalities.includes("image")
            ? { inputModalities: modalitiesOf(images.checked) }
            : {}),
          ...limitsChange(limits, m),
          ...thinkingChange(thinking, limits.reasoning, kind, m, model.trim()),
          ...pricesChange(prices, m),
        };
    if (Object.keys(change).length === 0) {
      onSaved();
      return;
    }
    const done = await mutation.run(
      () => updateCatalogModel(m.alias, change),
      (saved) => `Saved ${saved.alias}: ${saved.gatewayModel}.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label={`Edit ${m.alias}`}>
      <FormRow className="mt-1">
        <LabelField value={label} onChange={setLabel} />
        <ProviderField providers={providers} value={providerId} onChange={setProviderId} />
        <ModelIdField
          providerId={providerId}
          value={model}
          onChange={setModel}
          onReportsImages={images.suggest}
        />
      </FormRow>
      {transcription ? (
        <AudioPriceField value={audioPrice} onChange={setAudioPrice} />
      ) : (
        <>
          <ImagesField choice={images} />
          <LimitsFields choice={limits} defaults={tokenDefaults} />
          <PricesFields
            choice={prices}
            providerId={providerId}
            model={model}
            limits={limits}
            prefill={false}
          />
          <ThinkingFields
            choice={thinking}
            reasoning={limits.reasoning}
            kind={kind}
            model={model.trim()}
          />
        </>
      )}
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <Button type="submit" variant="primary" className="mt-3" loading={mutation.pending}>
        Save {m.alias}
      </Button>
    </form>
  );
}

export function AddCatalogForm({
  providers,
  tokenDefaults,
  mutation,
  onAdded,
}: {
  readonly providers: readonly ModelProvider[];
  readonly tokenDefaults: TokenDefaults | undefined;
  readonly mutation: Mutation;
  readonly onAdded: () => void;
}) {
  const id = useId();
  const [alias, setAlias] = useState("");
  const [label, setLabel] = useState("");
  const [providerId, setProviderId] = useState(providers[0]?.id ?? "");
  const [model, setModel] = useState("");
  const images = useImageChoice(false);
  const limits = useLimitsChoice();
  const thinking = useThinkingChoice();
  const prices = usePricesChoice();
  const kind = providers.find((p) => p.id === providerId)?.kind;
  const [capability, setCapability] = useState<ModelCapability>("chat");
  const [audioPrice, setAudioPrice] = useState("");
  const transcription = capability === "transcription";

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const base = {
      alias: alias.trim(),
      providerId,
      model: model.trim(),
      label: label.trim() === "" ? null : label.trim(),
    };
    const done = await mutation.run(
      () =>
        addCatalogModel(
          transcription
            ? {
                ...base,
                capability: "transcription",
                usdPerAudioMinute: audioPriceOf(audioPrice),
              }
            : {
                ...base,
                ...(images.checked ? { inputModalities: modalitiesOf(true) } : {}),
                ...limitsChange(limits),
                ...thinkingChange(thinking, limits.reasoning, kind, undefined, model.trim()),
                ...pricesChange(prices),
              },
        ),
      (added) =>
        isTranscription(added)
          ? `Added ${added.alias} (${added.gatewayModel}) for dictation. Choose it under Dictation to use it.`
          : `Published ${added.alias} (${added.gatewayModel}). Team admins can enable it now.`,
    );
    if (done) {
      setAlias("");
      setLabel("");
      setModel("");
      setCapability("chat");
      setAudioPrice("");
      images.reset();
      limits.reset();
      thinking.reset();
      prices.reset();
      onAdded();
    }
  }

  return (
    <form onSubmit={onSubmit} aria-label="Add a catalog model">
      <FormRow className="mt-0">
        <Field label="Alias">
          <TextInput
            required
            maxLength={64}
            pattern={ALIAS_PATTERN}
            placeholder="kimi"
            aria-describedby={`${id}-alias`}
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
          />
        </Field>
        <LabelField value={label} onChange={setLabel} />
        <Field label="Used for">
          <Select
            value={capability}
            onChange={(e) => setCapability(e.target.value as ModelCapability)}
          >
            <option value="chat">Chat</option>
            <option value="transcription">Dictation (transcription)</option>
          </Select>
        </Field>
        <ProviderField providers={providers} value={providerId} onChange={setProviderId} />
        <ModelIdField
          providerId={providerId}
          value={model}
          onChange={setModel}
          onReportsImages={images.suggest}
        />
      </FormRow>
      <p id={`${id}-alias`} className="m-0 mb-3 text-sm text-console-muted">
        Alias: lowercase letters, digits, dots, dashes and underscores, such as <code>fast</code>,{" "}
        <code>smart</code> or <code>kimi-k2.7-code</code>. It can&apos;t be renamed later.
      </p>
      {transcription ? (
        <>
          <p className="m-0 mb-3 text-sm text-console-muted">
            A dictation model transcribes the composer&apos;s recordings when the Site setting
            Dictation is Site model. Workspaces never see it in their model lists. Fixed once added.
          </p>
          <AudioPriceField value={audioPrice} onChange={setAudioPrice} />
        </>
      ) : (
        <>
          <ImagesField choice={images} />
          <LimitsFields choice={limits} defaults={tokenDefaults} />
          <PricesFields
            choice={prices}
            providerId={providerId}
            model={model}
            limits={limits}
            prefill
          />
          <ThinkingFields
            choice={thinking}
            reasoning={limits.reasoning}
            kind={kind}
            model={model.trim()}
          />
        </>
      )}
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <Button
        type="submit"
        variant="primary"
        className="mt-3"
        disabled={providerId === ""}
        loading={mutation.pending}
      >
        Add to catalog
      </Button>
    </form>
  );
}

const modalitiesOf = (images: boolean): string[] => (images ? ["text", "image"] : ["text"]);

interface ImageChoice {
  readonly checked: boolean;
  /** The admin's own click: from then on the provider's hint no longer changes it. */
  readonly set: (v: boolean) => void;
  /** The provider reports the picked model takes images: tick the box unless the admin chose. */
  readonly suggest: () => void;
  readonly reset: () => void;
}

function useImageChoice(initial: boolean): ImageChoice {
  const [checked, setChecked] = useState(initial);
  const [chosen, setChosen] = useState(false);
  return {
    checked,
    set: (v) => {
      setChosen(true);
      setChecked(v);
    },
    suggest: () => {
      if (!chosen) setChecked(true);
    },
    reset: () => {
      setChosen(false);
      setChecked(initial);
    },
  };
}

function ImagesField({ choice }: { readonly choice: ImageChoice }) {
  return (
    <Checkbox
      className="mb-3"
      label="Accepts images (vision)."
      hint="Image attachments and images the agent reads are shown to the model only when this is on."
      checked={choice.checked}
      onChange={(e) => choice.set(e.target.checked)}
    />
  );
}

function LabelField({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (v: string) => void;
}) {
  return (
    <Field label="Shown as (optional)">
      <TextInput
        maxLength={200}
        placeholder="Kimi K2.7 Code"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

function ProviderField({
  providers,
  value,
  onChange,
}: {
  readonly providers: readonly ModelProvider[];
  readonly value: string;
  readonly onChange: (v: string) => void;
}) {
  return (
    <Field label="Provider">
      <Select required value={value} onChange={(e) => onChange(e.target.value)}>
        {providers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

type Listing =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "ready"; readonly data: ProviderModels }
  | { readonly status: "error"; readonly error: ApiError };

/**
 * The model id, typed or picked from what the provider serves: the gateway's list (cached in
 * Bifrost) loads with the provider, and "Ask the provider" has the gateway list them again with
 * the provider's key. A free-text input with a datalist, so an unlisted model still works.
 */
export function ModelIdField({
  providerId,
  value,
  onChange,
  onReportsImages,
}: {
  readonly providerId: string;
  readonly value: string;
  readonly onChange: (v: string) => void;
  /** Called when the typed or picked id is one the provider reports as accepting images. */
  readonly onReportsImages?: () => void;
}) {
  const id = useId();
  const [listing, setListing] = useState<Listing>({ status: "idle" });

  useEffect(() => {
    if (providerId === "") return;
    let current = true;
    setListing({ status: "loading" });
    void listProviderModels(providerId).then((res) => {
      if (current) {
        setListing(
          res.ok ? { status: "ready", data: res.data } : { status: "error", error: res.error },
        );
      }
    });
    return () => {
      current = false;
    };
  }, [providerId]);

  async function refresh() {
    setListing({ status: "loading" });
    const res = await refreshProviderModels(providerId);
    setListing(
      res.ok ? { status: "ready", data: res.data } : { status: "error", error: res.error },
    );
  }

  const models = listing.status === "ready" ? listing.data.models : [];
  return (
    <>
      <Field label="Model">
        <TextInput
          required
          maxLength={200}
          list={`${id}-models`}
          autoComplete="off"
          spellCheck={false}
          placeholder="kimi-k2.7-code"
          aria-describedby={`${id}-status`}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            if (listing.status === "ready" && listing.data.imageModels.includes(e.target.value)) {
              onReportsImages?.();
            }
          }}
        />
        <datalist id={`${id}-models`}>
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </Field>
      <Button
        disabled={providerId === "" || listing.status === "loading"}
        onClick={() => void refresh()}
      >
        Ask the provider for its models
      </Button>
      <p id={`${id}-status`} role="status" className="m-0 basis-full text-sm text-console-muted">
        {listingText(listing)}
      </p>
    </>
  );
}

function listingText(listing: Listing): string {
  switch (listing.status) {
    case "idle":
      return "";
    case "loading":
      return "Listing the provider's models…";
    case "error":
      return `${listing.error.message} You can still type the model id.`;
    case "ready": {
      const { models, discovery, detail, truncated } = listing.data;
      if (discovery === "failed") {
        return `The provider refused to list its models${detail ? `: ${detail}` : ""}. Check its key and endpoint, or type the model id.`;
      }
      if (models.length === 0) {
        return "No models listed yet. Ask the provider, or type the model id.";
      }
      const shown = `${models.length}${truncated ? "+" : ""} model${models.length === 1 ? "" : "s"}`;
      return `${shown} available: pick one from the suggestions or type another.`;
    }
  }
}
