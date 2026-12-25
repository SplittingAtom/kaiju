"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { SettleGate } from "./settle-gate";

/** A SettleGate per page (KOBE-1081): a fresh one on every navigation, so each page settles. */
export function RouteSettleGate({ children }: { readonly children: ReactNode }) {
  return <SettleGate key={usePathname() ?? ""}>{children}</SettleGate>;
}
