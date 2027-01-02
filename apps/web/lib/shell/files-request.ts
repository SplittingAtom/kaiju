import { windowRequest } from "./window-request";

/**
 * Asks the workspace to show its Files panel (KOBE-819): the bell in the bar sits outside the
 * workspace's rail, so a Repo conversion notice's "Show in Files" goes through this event. The
 * workspace's rail answers by revealing the Files section, where the project's Repo row and its
 * Convert to repo… are. `projectId` names the project the notice is about.
 */
export interface ShowFilesRequest {
  readonly projectId: string;
}

export const SHOW_FILES_EVENT = "kaiju:show-files";

const showFiles = windowRequest<ShowFilesRequest, ShowFilesRequest>(
  SHOW_FILES_EVENT,
  (detail) => detail as ShowFilesRequest,
);

export const requestShowFiles = showFiles.request;

/** Calls `show` for every request; returns the unsubscribe. */
export const onShowFilesRequest = showFiles.listen;
