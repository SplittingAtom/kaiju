"use client";

import type { ThinkingLevel } from "@kaiju/protocol";
import { useId, useState, useSyncExternalStore } from "react";
import type { TeamModels } from "../../lib/admin/api/team/models";
import {
  FOLLOW_DEFAULT,
  aliasName,
  modelChoices,
  pickedModel,
  pickerOptions,
  pickerValue,
  type ModelChoices,
} from "../../lib/chat/model-choices";
import type { ThreadController } from "../../lib/chat/thread-controller";
import { isBusy, type ThreadState } from "../../lib/chat/thread-state";
import type { MenuBinding } from "../../lib/shell/menu";
import { useBindCommands } from "../shell/command-bindings";
import { ModelListbox } from "./model-listbox";
import { useChatSession } from "./kaiju-runtime";
import {
  THINKING_LABELS,
  ThinkingPicker,
  shownThinking,
  thinkingChoices,
  thinkingDefaultLabel,
} from "./thinking-picker";
import { useThreadTeamModels } from "./use-team-models";
import styles from "./chat.module.css";

/** The model chooser's accessible name (tests, the command palette and `/model` name it so). */
const MODEL_LABEL = "Model for this conversation";

/**
 * `/model` (KOBE-224): the picker's own choices and `choose`, or why it can't change now.
 */
function modelBinding(
  models: TeamModels,
  choices: ModelChoices,
  blocker: string | null,
  choose: (value: string) => void,
): MenuBinding {
  const { enabled, chosen, pinned } = choices;
  if (pinned !== null) {
    return { choices: [], blocker: `This agent always uses ${aliasName(models, pinned)}.` };
  }
  if (enabled.length === 0 && chosen === null) {
    return { choices: [], blocker: "No models are enabled for your team yet." };
  }
  // KOBE-840: the picker's own options, the team default named as itself.
  const shown = pickerValue(choices);
  return {
    blocker,
    choices: pickerOptions(choices).map((o) => ({
      key: o.value,
      label: o.label,
      current: o.value === shown,
      onSelect: () => choose(o.value),
    })),
  };
}

/**
 * `/thinking` (KOBE-450, Pi's /thinking): the thinking picker's own choices (the model's default,
 * then the levels the team allows for the conversation's model), or why it can't change now.
 */
function thinkingBinding(
  models: TeamModels,
  alias: string | null,
  chosen: ThinkingLevel | null,
  blocker: string | null,
  choose: (level: ThinkingLevel | null) => void,
): MenuBinding {
  const { levels, default: fallback } = thinkingChoices(models, alias);
  if (levels.length === 0) {
    return { choices: [], blocker: "This conversation's model has no thinking levels to choose." };
  }
  const shown = shownThinking(chosen, levels);
  return {
    blocker,
    choices: [
      { key: "default", label: thinkingDefaultLabel(fallback), level: null },
      ...levels.map((l) => ({ key: l, label: THINKING_LABELS[l], level: l })),
    ].map((c) => ({
      key: c.key,
      label: c.label,
      current: c.level === shown,
      onSelect: () => choose(c.level),
    })),
  };
}

/** What the composer's model and thinking selectors show and do (KOBE-418: one reading). */
export interface ModelPickerData {
  readonly id: string;
  readonly models: TeamModels;
  readonly choices: ModelChoices;
  readonly disabled: boolean;
  readonly thinkingChosen: ThinkingLevel | null;
  readonly thinkingDisabled: boolean;
  readonly choose: (value: string) => void;
  readonly chooseThinking: (level: ThinkingLevel | null) => void;
}

/**
 * The conversation's model (D30; KOBE-41's open question): one of the team's enabled models, or
 * the team default (shown as that model, KOBE-840), and its thinking level (KOBE-260). On a new
 * conversation the choice is kept until the first message creates the thread; on an existing one
 * it is saved on the thread and used by its next runs. A choice the team has since disabled stays selected, marked unavailable,
 * with the way out. Publishes `/model`; null until the team's models are read, and never on a
 * conversation that can't run (`active` false: shared read-only, in Trash).
 */
export function useModelPicker({
  controller,
  state,
  isNew,
  active = true,
}: {
  readonly controller: ThreadController | null;
  readonly state: ThreadState;
  readonly isNew: boolean;
  readonly active?: boolean;
}): ModelPickerData | null {
  const id = useId();
  const session = useChatSession();
  const loaded = useThreadTeamModels();
  const draftAgent = useSyncExternalStore(
    session.subscribeDraftAgent,
    () => session.draftAgent,
    () => null,
  );
  const [draft, setDraft] = useState<string | null>(() => session.draftModel);
  const [draftThinking, setDraftThinking] = useState<ThinkingLevel | null>(
    () => session.draftThinking,
  );
  const disabled =
    state.summary?.deletedAt != null || isBusy(state, "model") || (!isNew && !controller);

  // The agent's pinned model wins over the conversation's choice (user decision, KOBE-44): the
  // picker shows it, locked. The pin comes from the server's agent resolver (KOBE-47 seam).
  const agentModel = isNew ? (draftAgent?.model ?? null) : (state.agentModel ?? null);
  const all =
    active && loaded.status === "ready"
      ? modelChoices(loaded.data, isNew ? draft : (state.summary?.model ?? null), agentModel)
      : undefined;
  const choose = (value: string) => {
    // The team default's own entry follows the team default (KOBE-840: no "Team default" entry).
    const model = all ? pickedModel(all, value) : value === FOLLOW_DEFAULT ? null : value;
    if (isNew) {
      setDraft(model);
      session.setDraftModel(model);
      return;
    }
    void controller?.setModel(model);
  };
  // KOBE-260: the conversation's thinking level, kept like the model on a new conversation.
  const chooseThinking = (level: ThinkingLevel | null) => {
    if (isNew) {
      setDraftThinking(level);
      session.setDraftThinking(level);
      return;
    }
    void controller?.setThinkingLevel(level);
  };
  const thinkingChosen = isNew ? draftThinking : (state.summary?.thinkingLevel ?? null);
  const thinkingDisabled =
    state.summary?.deletedAt != null || isBusy(state, "thinking") || (!isNew && !controller);
  useBindCommands(
    loaded.status === "ready" && all
      ? {
          "choose-model": modelBinding(
            loaded.data,
            all,
            disabled ? "The model can't be changed right now." : null,
            choose,
          ),
          "choose-thinking": thinkingBinding(
            loaded.data,
            all.pinned ?? all.chosen,
            thinkingChosen,
            thinkingDisabled ? "The thinking level can't be changed right now." : null,
            chooseThinking,
          ),
        }
      : {},
  );
  if (loaded.status !== "ready" || all === undefined) return null;
  return {
    id,
    models: loaded.data,
    choices: all,
    disabled,
    thinkingChosen,
    thinkingDisabled,
    choose,
    chooseThinking,
  };
}

/** The model's logo by alias (KOBE-892): the team list's, or none (the neutral icon). */
const aliasLogo = (models: TeamModels, alias: string) =>
  models.models.find((m) => m.alias === alias)?.logo;

/**
 * The model listbox and the thinking level, in the composer's toolbar (KOBE-418). The model is a
 * listbox with each model's logo (KOBE-892, `ModelListbox`; keyboard and screen readers as a
 * native select); the thinking level is assistant-ui's Reasoning effort pills (KOBE-556). The
 * hints stay short there: a pinned model says so in its description and tooltip.
 */
export function ModelSelects({
  picker,
  compact = false,
}: {
  readonly picker: ModelPickerData;
  /** The smaller pills on the line below the composer (KOBE-450). */
  readonly compact?: boolean;
}) {
  const { id, models, choices, disabled, thinkingChosen, thinkingDisabled } = picker;
  const { enabled, chosen, unavailable, pinned } = choices;

  if (pinned !== null) {
    const name = aliasName(models, pinned);
    const hint = `This agent always uses ${name}.`;
    return (
      <>
        <span className={styles.modelPicker}>
          <ModelListbox
            label={MODEL_LABEL}
            value={pinned}
            options={[{ value: pinned, label: name, logo: aliasLogo(models, pinned) }]}
            disabled
            describedBy={`${id}-pinned`}
            title={hint}
            compact={compact}
            onChoose={() => undefined}
          />
        </span>
        <span id={`${id}-pinned`} className={styles.visuallyHidden}>
          {hint}
        </span>
        <ThinkingPicker
          models={models}
          alias={pinned}
          chosen={thinkingChosen}
          disabled={thinkingDisabled}
          onChoose={picker.chooseThinking}
          compact={compact}
        />
      </>
    );
  }

  if (enabled.length === 0 && chosen === null) {
    return (
      <span className={styles.pickerNote} id={`${id}-none`}>
        No models are enabled for your team yet.
      </span>
    );
  }

  const options = pickerOptions(choices).map((o) => ({
    ...o,
    logo: o.value === FOLLOW_DEFAULT ? undefined : aliasLogo(models, o.value),
  }));
  if (unavailable && chosen !== null) {
    options.push({
      value: chosen,
      label: `${aliasName(models, chosen)} (unavailable)`,
      logo: aliasLogo(models, chosen),
    });
  }
  return (
    <>
      <span className={styles.modelPicker}>
        <ModelListbox
          label={MODEL_LABEL}
          value={pickerValue(choices)}
          options={options}
          disabled={disabled}
          invalid={unavailable}
          describedBy={unavailable ? `${id}-unavailable` : undefined}
          compact={compact}
          onChoose={picker.choose}
        />
      </span>
      {!unavailable && (
        <ThinkingPicker
          models={models}
          alias={chosen}
          chosen={thinkingChosen}
          disabled={thinkingDisabled}
          onChoose={picker.chooseThinking}
          compact={compact}
        />
      )}
    </>
  );
}

/**
 * A model the team has since disabled (the select stays on it, marked): the way out, on its own
 * line in the composer, outside the selectors so a folded menu never hides it.
 */
export function ModelWarning({ picker }: { readonly picker: ModelPickerData }) {
  const { id, models, choices } = picker;
  const { chosen, unavailable, pinned } = choices;
  if (pinned !== null || !unavailable || chosen === null) return null;
  return (
    <p id={`${id}-unavailable`} role="alert" className={styles.modelWarning}>
      {aliasName(models, chosen)} isn&apos;t enabled for your team any more, so messages here
      can&apos;t run. Pick another model, or ask a team admin to enable it.
    </p>
  );
}
