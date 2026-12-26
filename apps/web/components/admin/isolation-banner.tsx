"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getIsolation } from "../../lib/admin/api/site/isolation";
import { consoleHref } from "../../lib/admin/nav/registry";
import { Notice } from "../ui/console";
import { useSettleReport } from "../ui/settle-gate";

/** Fired by the Isolation page after a re-check, with `detail` = the new state. */
export const ISOLATION_EVENT = "kaiju:isolation";

/**
 * Spec D4: without a gVisor/Kata runtime "the admin console shows the fix". Site pages show
 * this banner while agents are disabled; the Isolation page has the details and the fix.
 */
export function IsolationBanner({ hidden }: { readonly hidden: boolean }) {
  const [missing, setMissing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useSettleReport(loaded);

  useEffect(() => {
    const update = (e: Event) => setMissing((e as CustomEvent<string>).detail === "missing");
    window.addEventListener(ISOLATION_EVENT, update);
    return () => window.removeEventListener(ISOLATION_EVENT, update);
  }, []);

  useEffect(() => {
    let current = true;
    getIsolation().then(
      (res) => {
        if (current) {
          setMissing(res.ok && res.data.state === "missing");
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

  if (!missing || hidden) return null;
  return (
    <Notice tone="warn" role="alert" className="mt-0 mb-4">
      <strong>Agents are disabled:</strong> the isolation runtime is missing.{" "}
      <Link href={`${consoleHref("site")}/isolation`}>See how to fix it</Link>.
    </Notice>
  );
}
