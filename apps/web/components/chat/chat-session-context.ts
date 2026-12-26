"use client";

import { createContext } from "react";
import type { ChatSession } from "../../lib/chat/session";

/**
 * The team's chat session (ChatApp provides it). Its own module (KOBE-1080), so the workspace
 * frame can provide it without importing the assistant-ui runtime (`kaiju-runtime.tsx`), which
 * loads with the chat itself.
 */
export const ChatSessionContext = createContext<ChatSession | null>(null);
