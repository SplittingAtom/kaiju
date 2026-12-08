/**
 * Split conversations (KOBE-916..919) are behind a flag until their layout lands (SC-B, KOBE-917):
 * on in this browser with `localStorage["kaiju.splitConversations"] = "on"`. Off, `?thread2` is
 * neither read nor written and the chat holds one conversation, as before.
 */
export const SPLIT_FLAG_KEY = "kaiju.splitConversations";

export function splitConversationsOn(): boolean {
  try {
    return typeof window !== "undefined" && localStorage.getItem(SPLIT_FLAG_KEY) === "on";
  } catch {
    // Storage blocked: the flag is off.
    return false;
  }
}
