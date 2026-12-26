"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { getSiteModels, type GatewayStatus } from "../../../lib/admin/api/site/models";
import {
  Button,
  Notice,
  PageHeader,
  Section,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useEntityPanel,
} from "../../ui/console";
import { PageMutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { CatalogSection } from "./model-catalog";
import { PriceListSection } from "./model-price-list";
import { ProvidersSection } from "./model-providers";
import { DictationSection } from "./model-dictation";

/** A definition list of label and value pairs, side by side. */
const DL = "m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 [&_dd]:m-0 [&_dt]:font-medium";

/** The page's tabs (KOBE-974): Models first; Providers is `?tab=providers` in the address. */
export type SiteModelsTab = "models" | "providers";

/** The tab an address opens on; anything but `providers` is Models. */
export function siteModelsTabOf(search: string): SiteModelsTab {
  return new URLSearchParams(search).get("tab") === "providers" ? "providers" : "models";
}

/** Keeps the address in step with the tab (Models, the default, needs no parameter). */
function showTabInUrl(tab: SiteModelsTab): void {
  const url = new URL(window.location.href);
  if (tab === "models") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  window.history.replaceState(window.history.state, "", url);
}

/**
 * Site console: models and providers (spec D6, D8, D30; KOBE-44 over KOBE-40's
 * `/v1/site/models`). Whether the model gateway (Bifrost) has caught up with the last change,
 * then two tabs (KOBE-974): Models (the catalog, selected first) and Providers (with write-only
 * keys). Each is a list with a + that opens its form in a side panel (KOBE-997).
 */
export function SiteModelsPage() {
  const { state, reload } = useResource(getSiteModels);
  const mutation = useMutation();
  const [tab, setTab] = useState<SiteModelsTab>(() =>
    typeof window === "undefined" ? "models" : siteModelsTabOf(window.location.search),
  );
  // Set by "Go to Providers": focus moves to the Providers heading once its tab shows.
  const [focusProviders, setFocusProviders] = useState(false);
  const providersPanel = useEntityPanel<string>();
  const modelsPanel = useEntityPanel<string>();
  const panelOpen = providersPanel.open || modelsPanel.open;
  // The tab follows the address: an in-page link (Next's router, when mounted) and Back.
  const routed = useSearchParams()?.get("tab");
  useEffect(() => {
    if (routed !== undefined) setTab(routed === "providers" ? "providers" : "models");
  }, [routed]);
  useEffect(() => {
    const follow = () => setTab(siteModelsTabOf(window.location.search));
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);

  function choose(next: string) {
    const chosen: SiteModelsTab = next === "providers" ? "providers" : "models";
    setTab(chosen);
    setFocusProviders(false);
    showTabInUrl(chosen);
  }

  return (
    <>
      <PageHeader
        title="Models and providers"
        description="Add the model providers your site may use, then publish their models in the catalog under short aliases. Sandboxes reach models only through Kaiju's model gateway, with a session token of their own; provider keys never enter a sandbox."
      />
      <ResourceView state={state} label="models">
        {(data) => (
          <>
            <GatewayStatusView
              gateway={data.gateway}
              configured={data.configured}
              onCheck={reload}
            />
            <PageMutationStatus
              error={mutation.error}
              notice={mutation.notice}
              panelOpen={panelOpen}
            />
            <Tabs value={tab} onValueChange={choose} className="mt-6">
              <TabsList label="Models and providers">
                <TabsTrigger value="models">Models</TabsTrigger>
                <TabsTrigger value="providers">Providers</TabsTrigger>
              </TabsList>
              <TabsContent value="models">
                {data.priceList && (
                  <PriceListSection
                    status={data.priceList}
                    catalog={data.catalog}
                    mutation={mutation}
                    onChanged={reload}
                  />
                )}
                <CatalogSection
                  catalog={data.catalog}
                  providers={data.providers}
                  tokenDefaults={data.tokenDefaults}
                  mutation={mutation}
                  panel={modelsPanel}
                  onChanged={reload}
                  onGoToProviders={() => {
                    choose("providers");
                    setFocusProviders(true);
                  }}
                />
                <DictationSection catalog={data.catalog} />
              </TabsContent>
              <TabsContent value="providers">
                <ProvidersSection
                  providers={data.providers}
                  catalog={data.catalog}
                  configured={data.configured}
                  mutation={mutation}
                  panel={providersPanel}
                  onChanged={reload}
                  focusHeading={focusProviders}
                />
              </TabsContent>
            </Tabs>
          </>
        )}
      </ResourceView>
    </>
  );
}

/** Sync with Bifrost (KOBE-40 `gateway`): in sync, catching up, or failing with its last error. */
export function GatewayStatusView({
  gateway,
  configured,
  onCheck,
}: {
  readonly gateway: GatewayStatus;
  readonly configured: boolean;
  readonly onCheck: () => void;
}) {
  if (!configured) {
    return (
      <Notice tone="warn" role="status">
        <p>Model gateway: not configured on this site.</p>
      </Notice>
    );
  }
  const failing = !gateway.inSync && gateway.lastError !== null;
  const details = (
    <dl className={DL}>
      <dt>Last synced</dt>
      <dd>
        <DateTime value={gateway.lastSyncedAt} />
      </dd>
      <dt>Last attempt</dt>
      <dd>
        <DateTime value={gateway.lastAttemptAt} />
      </dd>
      {gateway.lastError !== null && (
        <>
          <dt>Last error</dt>
          <dd className="break-all">
            <code>{gateway.lastError}</code>
          </dd>
        </>
      )}
    </dl>
  );
  const body = (
    <>
      {/* A live region in every state, so a change after "Check again" is announced. */}
      <p role="status">
        {gateway.inSync
          ? "In sync: the gateway has every change."
          : failing
            ? "Not in sync: the last attempt to update the gateway failed. Kaiju keeps retrying."
            : "Catching up: the latest change reaches the gateway within seconds."}
      </p>
      {details}
    </>
  );
  const check = (
    <Button size="sm" onClick={onCheck}>
      Check again
    </Button>
  );
  return (
    <Section id="gateway-heading" title="Model gateway">
      {failing ? (
        // The error colours only: the status above already announces it, so no second alert.
        <Notice tone="error" role="none" actions={check}>
          {body}
        </Notice>
      ) : (
        <>
          {body}
          <div className="mt-2">{check}</div>
        </>
      )}
    </Section>
  );
}
