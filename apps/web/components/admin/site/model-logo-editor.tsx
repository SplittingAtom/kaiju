"use client";

import {
  BUNDLED_MODEL_LOGOS,
  MODEL_LOGO_MAX_BYTES,
  type BundledModelLogoId,
  type ModelLogo,
  type ModelLogoTarget,
} from "@kaiju/protocol";
import { useId, useState, type ChangeEvent } from "react";
import {
  chooseModelLogo,
  resetModelLogo,
  uploadModelLogo,
} from "../../../lib/admin/api/site/models";
import { Button, Field, Select, useFieldControl } from "../../ui/console";
import { ModelLogoIcon, modelLogoSourceLabel } from "../../ui/model-logo";
import type { Mutation } from "../use-resource";

/** The logo and where it comes from, for a table cell (KOBE-892). */
export function LogoCell({ logo }: { readonly logo: ModelLogo | undefined }) {
  return (
    <span className="inline-flex items-center gap-2">
      <ModelLogoIcon logo={logo} className="size-5" />
      <span className="text-sm text-console-muted">{modelLogoSourceLabel(logo)}</span>
    </span>
  );
}

const ACCEPT = ".png,.svg,image/png,image/svg+xml";

/**
 * A provider's or catalog model's logo (KOBE-892): choose another bundled icon, upload a PNG or
 * SVG (at most 256 KiB and 512 px a side; the server checks the type and refuses an unsafe SVG
 * with the reason), or go back to the automatic one. Each change applies at once and is audited.
 */
export function ModelLogoEditor({
  target,
  id,
  name,
  logo,
  mutation,
  onChanged,
}: {
  readonly target: ModelLogoTarget;
  readonly id: string;
  /** The provider's or model's name, for the messages. */
  readonly name: string;
  readonly logo: ModelLogo | undefined;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const fileId = useId();
  const overridden = logo?.source === "uploaded" || logo?.source === "chosen";
  const [icon, setIcon] = useState<string>(logo?.source === "chosen" ? (logo.icon ?? "") : "");
  const [tooBig, setTooBig] = useState(false);

  const apply = async (change: Parameters<Mutation["run"]>[0], notice: string) => {
    if (await mutation.run(change, () => notice)) onChanged();
  };

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!file) return;
    const big = file.size > MODEL_LOGO_MAX_BYTES;
    setTooBig(big);
    if (big) return;
    void apply(() => uploadModelLogo(target, id, file), `Uploaded a logo for ${name}.`);
  };

  return (
    <div className="flex flex-col gap-3" data-model-logo-editor={`${target}:${id}`}>
      <p className="m-0 flex items-center gap-2">
        <ModelLogoIcon logo={logo} className="size-8" />
        <span>
          Logo of {name}: {modelLogoSourceLabel(logo)}
        </span>
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Bundled icon">
          <Select value={icon} onChange={(e) => setIcon(e.currentTarget.value)}>
            <option value="" disabled>
              Choose an icon…
            </option>
            {BUNDLED_MODEL_LOGOS.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </Select>
        </Field>
        <Button
          size="sm"
          disabled={mutation.pending || icon === ""}
          onClick={() =>
            void apply(
              () => chooseModelLogo(target, id, icon as BundledModelLogoId),
              `${name} now shows the chosen icon.`,
            )
          }
        >
          Use this icon
        </Button>
      </div>
      <Field
        id={fileId}
        label="Upload a logo"
        hint="PNG or SVG, at most 256 KiB and 512 × 512 px. SVGs with scripts, event handlers or external references are refused."
        error={tooBig ? "This file is over 256 KiB." : undefined}
      >
        <FileInput disabled={mutation.pending} onChange={onFile} />
      </Field>
      <div>
        <Button
          size="sm"
          variant="secondary"
          disabled={mutation.pending || !overridden}
          onClick={() =>
            void apply(() => resetModelLogo(target, id), `${name} is back to its automatic logo.`)
          }
        >
          Reset to automatic
        </Button>
      </div>
    </div>
  );
}

/** The file picker, wired to its Field's label, hint and error. */
function FileInput({
  disabled,
  onChange,
}: {
  readonly disabled: boolean;
  readonly onChange: (e: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <input
      type="file"
      accept={ACCEPT}
      disabled={disabled}
      onChange={onChange}
      {...useFieldControl({})}
    />
  );
}
