import { apiRequest, type ApiResult } from "../api/client";

/**
 * MCP Apps in the rail (KOBE-440, spec MA3, MA8, MA11): the member's apps, the ones a key of their
 * own would add ("Add your key"). The web launches no app cards since KOBE-975: a card app opens
 * when the agent calls its tool (the server's launch API stays for API clients).
 */
export interface RailApp {
  readonly appId: string;
  readonly connectorId: string;
  readonly connectorName: string;
  readonly tool: string;
  readonly title: string;
  /** The approved template's hash (the frame route serves only these bytes). */
  readonly sha256: string;
  /**
   * Where a site admin set it to open (KOBE-531, spec MA3 as amended 2026-10-31); `rail` apps are
   * also offered in the rail's Pickers. Absent from an older server means `chat`.
   */
  readonly placement?: AppPlacement;
  /**
   * The app's own icon (KOBE-1134): its connector's Icon URL as the server checked it by the logo
   * rules. Null or absent (an older server): the generic app icon. Checked again before use
   * (`components/apps/app-icon.tsx`).
   */
  readonly icon?: AppIcon | null;
}

/** Inline-safe SVG markup (the themed variant) or a raster `data:` URL. */
export type AppIcon = { readonly svg: string } | { readonly image: string };

/** Where an MCP App opens: the card, the canvas (the card a stub), or also the rail. */
export type AppPlacement = "chat" | "artifacts" | "rail";

export interface MissingKeyApp {
  readonly connectorId: string;
  readonly connectorName: string;
  readonly title: string;
}

export interface RailApps {
  readonly apps: readonly RailApp[];
  readonly needsKey: readonly MissingKeyApp[];
}

/** My connectors: a member's own connector keys (KOBE-105) and connected accounts (KOBE-835). */
export const MY_CONNECTOR_KEYS = "/me/connectors";

export function listRailApps(teamId: string, fetchFn?: typeof fetch): Promise<ApiResult<RailApps>> {
  return apiRequest<RailApps>("/v1/team/apps", { teamId, ...(fetchFn ? { fetchFn } : {}) });
}
