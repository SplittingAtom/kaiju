/**
 * The member's roster emails switch (KOBE-1146, Chris 2026-12-27): `roster_emails` in their own
 * preferences (`/v1/me/preferences`, Site-wide); absent is on. Off stops the emails about agent
 * roster proposals and decisions; the bell notices stay. Responses arrive camelized.
 */
import { apiRequest, type ApiResult } from "../api/client";

const PATH = "/v1/me/preferences";

interface PreferencesReply {
  readonly preferences: { readonly rosterEmails?: boolean | undefined };
}

const onOf = (r: ApiResult<PreferencesReply>): ApiResult<{ readonly on: boolean }> =>
  r.ok ? { ...r, data: { on: r.data.preferences.rosterEmails !== false } } : r;

export const getRosterEmails = async (): Promise<ApiResult<{ readonly on: boolean }>> =>
  onOf(await apiRequest<PreferencesReply>(PATH, {}));

export const putRosterEmails = async (on: boolean): Promise<ApiResult<{ readonly on: boolean }>> =>
  onOf(await apiRequest<PreferencesReply>(PATH, { method: "PUT", json: { roster_emails: on } }));
