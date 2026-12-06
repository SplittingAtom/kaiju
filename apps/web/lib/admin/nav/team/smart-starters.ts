import { READY, defineTeamSection } from "../types";

export default defineTeamSection({
  id: "smart-starters",
  label: "Smart Starters",
  description:
    "Suggestion chips in new conversations from what the workspace asks for and opens most: turn on, refresh, hide, pin.",
  group: "Workspace settings",
  order: 16,
  permission: "team.models.manage",
  status: READY,
});
