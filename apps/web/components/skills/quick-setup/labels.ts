import type { Column, TeamAccess, Verdict } from "../../../lib/skills/quick-setup-api";
import type { BadgeTone } from "../../ui/console";

export const COLUMN_LABELS: Readonly<Record<Column, string>> = {
  catalog: "Catalog",
  team: "Team",
  mine: "Mine",
};

export const COLUMNS: readonly Column[] = ["catalog", "team", "mine"];

export const ACCESS_LABELS: Readonly<Record<TeamAccess, string>> = {
  required: "Required (always loaded)",
  default_on: "On by default (members may turn it off)",
  available: "Available (members turn it on)",
  hidden: "Hidden (only agents that name it)",
};

/** Short form for a tile's "team access" line. */
export const ACCESS_SHORT: Readonly<Record<TeamAccess, string>> = {
  required: "Required",
  default_on: "On by default",
  available: "Available",
  hidden: "Hidden",
};

export const VERDICT_TEXT: Readonly<Record<Verdict, string>> = {
  pass: "Scan: Pass",
  caution: "Scan: Caution",
  block: "Scan: Block",
};

export const VERDICT_TONE: Readonly<Record<Verdict, BadgeTone>> = {
  pass: "done",
  caution: "attention",
  block: "failed",
};

export const verdictText = (v: Verdict | null): string => (v ? VERDICT_TEXT[v] : "Not scanned yet");
