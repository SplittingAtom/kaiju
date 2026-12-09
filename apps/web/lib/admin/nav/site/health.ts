import { READY, defineSiteSection } from "../types";

export default defineSiteSection({
  id: "health",
  label: "System health",
  description:
    "The install's health: an overall status, Compute, Storage, Database, Services and Security, and every check with its threshold and what to do.",
  group: "System",
  order: 5,
  // site.health.view (KOBE-931): Owner and Admins.
  minRole: "admin",
  status: READY,
});
