"use client";

import { useEffect, useMemo, useState } from "react";
import { createAgentSuggestionApi, type AgentSuggestionApi } from "../../lib/agents/suggestion-api";
import { Section, Switch } from "../ui/console";
import { useSettleReport } from "../ui/settle-gate";

/**
 * My memory › Settings › **Suggest agents from my memory** (KOBE-1036, Agent builder 5.13): on
 * unless the member chose Don't suggest again under an offer or turned it off here. Applies to
 * every Workspace (one switch per member); saved at once.
 */
export function AgentSuggestionSetting({
  teamId,
  api: givenApi,
}: {
  readonly teamId: string;
  readonly api?: Pick<AgentSuggestionApi, "setting" | "setSetting">;
}) {
  const api = useMemo(() => givenApi ?? createAgentSuggestionApi(teamId), [givenApi, teamId]);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useSettleReport(enabled !== null || error !== "");

  useEffect(() => {
    let current = true;
    void api.setting().then((res) => {
      if (!current) return;
      if (res.ok) setEnabled(res.data.enabled);
      else setError("Couldn't load this setting.");
    });
    return () => {
      current = false;
    };
  }, [api]);

  const change = async (next: boolean) => {
    setSaving(true);
    setError("");
    const res = await api.setSetting(next);
    setSaving(false);
    if (res.ok) setEnabled(res.data.enabled);
    else setError("Couldn't save. Try again.");
  };

  return (
    <Section title="Settings" level={2}>
      <Switch
        label="Suggest agents from my memory"
        hint="When your own memories show you set something up the same way again and again, Kaiju offers once a week, under a reply, to build an agent for it. Only you see your memories; the offer never runs in scheduled conversations."
        checked={enabled ?? false}
        disabled={enabled === null || saving}
        onCheckedChange={(next) => void change(next)}
      />
      {error !== "" && (
        <p role="alert" className="m-0 text-sm">
          {error}
        </p>
      )}
    </Section>
  );
}
