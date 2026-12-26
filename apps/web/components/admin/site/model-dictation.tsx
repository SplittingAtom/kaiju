"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { CatalogModel } from "../../../lib/admin/api/site/models";
import {
  getSiteSettings,
  putSiteSettings,
  type DictationProvider,
} from "../../../lib/admin/api/site/settings";
import { Button, ChoiceGroup, Field, Radio, Section, Select, TextInput } from "../../ui/console";
import { ErrorNotice } from "../error-notice";
import { useMutation } from "../use-resource";

/** KOBE-1070: a catalog model used for composer dictation (never in a Workspace's pickers). */
export const isTranscription = (m: CatalogModel): boolean => m.capability === "transcription";

/** A transcription model's price, as the catalog shows it. */
export function audioPriceText(m: CatalogModel): string {
  const p = m.usdPerAudioMinute;
  return p === null || p === undefined ? "No price" : `$${p} per audio minute`;
}

/** The per-minute price input of a transcription model (empty: no price). */
export function AudioPriceField({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (v: string) => void;
}) {
  return (
    <Field
      label="Price per minute of audio (USD)"
      hint="Charged on the member's model budget for each minute dictated. Leave empty for no price."
    >
      <TextInput
        type="number"
        min={0}
        max={100}
        step="any"
        inputMode="decimal"
        placeholder="0.006"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

/** The field's text as a price: empty is null (no price). */
export const audioPriceOf = (text: string): number | null =>
  text.trim() === "" ? null : Number(text);

/**
 * The Site setting Dictation (KOBE-1070) on Site → Models: the browser's speech recognition (the
 * default), or the Site's transcription model through the model gateway.
 */
export function DictationSection({ catalog }: { readonly catalog: readonly CatalogModel[] }) {
  const models = catalog.filter(isTranscription);
  const mutation = useMutation();
  const [loaded, setLoaded] = useState(false);
  const [provider, setProvider] = useState<DictationProvider>("browser");
  const [alias, setAlias] = useState("");

  useEffect(() => {
    let current = true;
    void getSiteSettings().then((res) => {
      if (!current || !res.ok) return;
      setProvider(res.data.dictationProvider ?? "browser");
      setAlias(res.data.dictationModelAlias ?? "");
      setLoaded(true);
    });
    return () => {
      current = false;
    };
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await mutation.run(
      () =>
        putSiteSettings({
          dictationProvider: provider,
          dictationModelAlias: alias === "" ? null : alias,
        }),
      (saved) =>
        saved.dictationProvider === "site_model"
          ? `Dictation now uses ${saved.dictationModelAlias ?? "the Site's model"}.`
          : "Dictation now uses the browser.",
    );
  }

  return (
    <Section
      title="Dictation"
      level={3}
      description="Where the composer's mic button turns speech into text."
    >
      <form onSubmit={onSubmit} aria-label="Dictation">
        <ChoiceGroup legend="Composer dictation" stacked>
          <Radio
            name="dictation-provider"
            label="Browser (default)"
            hint="The browser's own speech recognition. Chrome and Edge send the audio to their vendor."
            checked={provider === "browser"}
            onChange={() => setProvider("browser")}
          />
          <Radio
            name="dictation-provider"
            label="Site model"
            hint="Recordings go through Kaiju's model gateway to the transcription model below, on each member's model budget. Kaiju stores no audio."
            checked={provider === "site_model"}
            onChange={() => setProvider("site_model")}
          />
        </ChoiceGroup>
        <Field
          label="Transcription model"
          hint={
            models.length === 0
              ? "Add a model used for Dictation to the catalog first."
              : "Models added to the catalog as used for Dictation."
          }
        >
          <Select value={alias} onChange={(e) => setAlias(e.target.value)}>
            <option value="">None</option>
            {models.map((m) => (
              <option key={m.alias} value={m.alias}>
                {m.label ?? m.alias}
              </option>
            ))}
          </Select>
        </Field>
        {mutation.error && <ErrorNotice error={mutation.error} />}
        {mutation.notice && (
          <p role="status" className="m-0 text-sm">
            {mutation.notice}
          </p>
        )}
        <Button
          type="submit"
          variant="primary"
          className="mt-3"
          disabled={!loaded}
          loading={mutation.pending}
        >
          Save dictation
        </Button>
      </form>
    </Section>
  );
}
