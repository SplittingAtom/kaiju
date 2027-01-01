import { READY, defineSiteSection } from "../types";

export default defineSiteSection({
  id: "skill-repos",
  label: "Skills Repos",
  description: "The git repository Kaiju's own skills come from, and their updates.",
  group: "Teams and agents",
  order: 33,
  minRole: "admin",
  status: READY,
});
