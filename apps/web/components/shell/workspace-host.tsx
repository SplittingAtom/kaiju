"use client";

import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import "../../app/chat-global.css";
import { isWorkspacePath } from "../../lib/shell/panels";
import type { WorkspaceRoute } from "../chat/chat-app";

/**
 * Loaded only on a workspace page (KOBE-1080): sign-in, setup and the invitation and password
 * pages never download the chat. Still server-rendered, so a panel's page is in the first HTML,
 * and Next preloads the chunk with the page.
 */
const ChatApp = dynamic(() => import("../chat/chat-app").then((m) => m.ChatApp));

/**
 * The workspace in the root layout (KOBE-452): on the chat and on every page that opens as a panel
 * over it (the consoles, Agents, Skills, the My area; `lib/shell/panels.ts`), the chat stays
 * mounted while the address changes, so a run keeps streaming and the draft, scroll and thread
 * stay as they were; the route's page renders in the panel. Every other page (sign-in, setup,
 * invitations) is rendered on its own.
 */
export function WorkspaceHost({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const route = useMemo<WorkspaceRoute>(
    () => ({
      pathname,
      page: children,
      push: (href) => router.push(href),
      replace: (href) => router.replace(href),
    }),
    [pathname, children, router],
  );
  if (!isWorkspacePath(pathname)) return children;
  return <ChatApp route={route} />;
}
