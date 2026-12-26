import type { Metadata } from "next";
import type { ReactNode } from "react";
import { MyAgentsShell } from "../../components/me/my-agents-shell";
import { RouteSettleGate } from "../../components/ui/route-settle-gate";
import "../admin/admin-global.css";

export const metadata: Metadata = { title: "My area" };

export default function MyAreaLayout({ children }: { readonly children: ReactNode }) {
  return (
    <MyAgentsShell>
      <RouteSettleGate>{children}</RouteSettleGate>
    </MyAgentsShell>
  );
}
