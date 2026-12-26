import { isWorkspacePath } from "../../../apps/web/lib/shell/panels.ts";

/**
 * Routes that server-render the workspace's chat frame (KOBE-1080: `next/dynamic` in
 * components/shell/workspace-host.tsx), so Next preloads its chunks with the page: the chat and
 * every panel over it. Route patterns (`/admin/site/[section]`) match by prefix like addresses.
 */
export const preloadsWorkspace = (route: string): boolean => isWorkspacePath(route);
