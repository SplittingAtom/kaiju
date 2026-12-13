"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchSiteAccess } from "../../../lib/admin/api/access";
import { getQuickSetupStatus } from "../../../lib/skills/quick-setup-api";

/**
 * The "QuickSetup" link in the Skills page header (KOBE-993): only for Site admins (owner or
 * admin), and only while Setup mode is on. Anyone else, or a failed check, sees nothing.
 */
export function QuickSetupLink() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let current = true;
    (async () => {
      const access = await fetchSiteAccess();
      if (!access.ok || access.data.siteRole === "user") return;
      const status = await getQuickSetupStatus();
      if (current && status.ok && status.data.on) setShown(true);
    })().catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  if (!shown) return null;
  return <Link href="/me/skills/quick-setup">QuickSetup</Link>;
}
