/**
 * The slice of `@earendil-works/pi-coding-agent` (MIT, the pinned Pi, PI_PINNED_VERSION) that
 * kaiju-codemode uses, declared here so the extension compiles without the package (as
 * `kaiju-exec/pi-api.d.ts`): Pi's extension loader resolves the specifier to its own copy.
 * `kaiju-codemode.real-pi.test.ts` proves it against the real package.
 */
declare module "@earendil-works/pi-coding-agent" {
  export interface CodemodeExtensionOptions {
    /** Offer the `models` helpers to scripts (Pi's default). */
    readonly models?: boolean;
    readonly mode?: "on" | "only";
    readonly inlineBudget?: number;
  }
  export function createCodemodeExtension(
    options?: CodemodeExtensionOptions,
  ): (pi: never) => void | Promise<void>;
}
