"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { consoleHref } from "../../lib/admin/nav/registry";
import { getQuickSetupStatus } from "../../lib/skills/quick-setup-api";
import { setupModeUntilText } from "../../lib/skills/setup-mode-until";
import { Notice } from "../ui/console";
import { useSettleReport } from "../ui/settle-gate";

/**
 * Site console banner (KOBE-993): shown while Setup mode is on, so nobody forgets it is. It turns
 * itself off after 7 days; Settings has the switch.
 */
export function SetupModeBanner({ hidden }: { readonly hidden: boolean }) {
  const [until, setUntil] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  useSettleReport(loaded);

  useEffect(() => {
    let current = true;
    getQuickSetupStatus().then(
      (res) => {
        if (current) {
          setUntil(res.ok && res.data.on ? res.data.until : undefined);
          setLoaded(true);
        }
      },
      () => {
        if (current) setLoaded(true);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  if (until === undefined || hidden) return null;
  return (
    <Notice tone="warn" className="mt-0 mb-4">
      <strong>Setup mode is on</strong>
      {until ? ` until ${setupModeUntilText(until)}` : ""}. Site admins can use QuickSetup on the
      Skills page. <Link href={`${consoleHref("site")}/settings`}>Open Settings</Link>.
    </Notice>
  );
}
