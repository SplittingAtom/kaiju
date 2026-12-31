import type { Model, Provider } from "@earendil-works/pi-ai";
import kaijuModels from "../../kaiju-models/index.js";
import type { ExtensionApiLike } from "../../kaiju-models/register.js";

/**
 * Test-only: the real kaiju-models with the three things Pi 1.12.0 needs before it warms a prompt
 * cache (KOBE-1077) and `kaijuModel()` does not declare: a cache lifetime, prices, and the adaptive
 * thinking flag. Pi refreshes 10 s before the lifetime ends, so 10.5 s means every 0.5 s, with about
 * 5 s of slack before it gives a late refresh up. The prices put every refresh above Pi's minimum
 * saving.
 */
const warmable = (model: Model): Model =>
  Object.assign({}, model, {
    promptCache: { short: 10.5 },
    cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    compat: { forceAdaptiveThinking: true },
  });

export default function kaijuModelsWarmable(api: ExtensionApiLike): Promise<void> {
  return kaijuModels(
    new Proxy(api, {
      get(target, key) {
        if (key === "registerProvider") {
          return (provider: Provider) =>
            target.registerProvider({
              ...provider,
              getModels: () => provider.getModels().map(warmable),
            });
        }
        if (key === "setModel") return (model: Model) => target.setModel(warmable(model));
        return Reflect.get(target, key) as unknown;
      },
    }),
  );
}
