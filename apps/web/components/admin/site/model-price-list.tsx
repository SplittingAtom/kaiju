"use client";

import Link from "next/link";
import {
  refreshPriceList,
  type CatalogModel,
  type PriceListStatus,
} from "../../../lib/admin/api/site/models";
import { Button, Notice, Section } from "../../ui/console";
import type { Mutation } from "../use-resource";
import { isPriced } from "./model-prices";

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const REFRESH_OFF: Readonly<Record<NonNullable<PriceListStatus["refresh"]["reason"]>, string>> = {
  host_not_allowed:
    "To refresh it, add models.dev to the Site egress ceiling: Kaiju fetches the list through the egress proxy.",
  no_egress_proxy: "This server has no egress proxy, so the list can't be refreshed here.",
};

/**
 * Model prices (KOBE-977): where the catalog editor's suggested prices come from (the models.dev
 * list bundled with this release, or one a Site admin refreshed through the egress proxy, MP-3),
 * and which catalog models are unpriced (MP-4: $0 calls, not capped by dollar budgets).
 */
export function PriceListSection({
  status,
  catalog,
  mutation,
  onChanged,
}: {
  readonly status: PriceListStatus;
  readonly catalog: readonly CatalogModel[];
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const unpriced = catalog.filter((m) => !isPriced(m)).map((m) => m.alias);

  async function refresh() {
    const done = await mutation.run(
      refreshPriceList,
      (r) =>
        `Refreshed the price list from models.dev: ${r.models.toLocaleString("en-US")} priced models from ${r.providers} providers. Saved prices don't change until you edit a model.`,
    );
    if (done) onChanged();
  }

  return (
    <Section
      id="prices-heading"
      title="Model prices"
      description="Prices turn token counts into dollars for usage reports and dollar budgets. When you add or edit a catalog model, Kaiju suggests the prices models.dev publishes for it; they apply only once you save the model."
    >
      <p className="m-0">
        Suggestions come from the{" "}
        {status.kind === "refreshed"
          ? "models.dev list refreshed on"
          : "models.dev list bundled with this release, from"}{" "}
        {day(status.fetchedAt)}.
      </p>
      {status.refresh.available ? (
        <div className="mt-2">
          <Button size="sm" disabled={mutation.pending} onClick={() => void refresh()}>
            Refresh prices
          </Button>
        </div>
      ) : (
        <p className="m-0 mt-1 text-sm text-console-muted">
          {REFRESH_OFF[status.refresh.reason ?? "host_not_allowed"]}{" "}
          {status.refresh.reason === "host_not_allowed" && (
            <Link href="/admin/site/egress">Site egress ceiling</Link>
          )}
        </p>
      )}
      {unpriced.length > 0 && (
        <Notice tone="warn" className="mt-3">
          <p>
            {unpriced.length === 1 ? "1 catalog model is" : `${unpriced.length} catalog models are`}{" "}
            unpriced ({unpriced.join(", ")}): their calls cost $0, so dollar budgets don&apos;t cap
            them; token budgets still do. Set their prices in the catalog below.
          </p>
        </Notice>
      )}
    </Section>
  );
}
