import { defineDomain } from "./types.js";

/** Platform Foundation (KOBE-5–11); System health (KOBE-928). */
export const platform = defineDomain({
  team: [],
  // System health (KOBE-928): check results, their status changes and background job passes.
  // No team data; written by the server's checks runner and jobs, read by site admins only.
  siteWide: ["system_health_latest", "system_health_transitions", "system_job_runs"],
  grants: {
    system_health_latest: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    system_health_transitions: ["SELECT", "INSERT", "DELETE"],
    system_job_runs: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  },
  teamReferencing: {},
});
