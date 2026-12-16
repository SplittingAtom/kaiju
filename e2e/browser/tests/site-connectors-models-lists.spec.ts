import { expect, test } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-997 (LP-A, with KOBE-973 and KOBE-974): the Site connector registry and Models and
 * providers as lists first. `KAIJU_USER` is a site admin; `KAIJU_CONNECTOR` names a registered
 * connector (default `catalyst_2`). Read-only: it opens and closes panels, switches tabs and
 * changes nothing. Run on gate1: `npx playwright test site-connectors-models-lists`.
 */
const NAME = process.env["KAIJU_CONNECTOR"] ?? "catalyst_2";

test("connector registry: + opens the register panel, the row has icon actions and a switch", async ({
  page,
}) => {
  await page.goto("/admin/site/connectors");
  const panel = panelOf(page);
  await expect(panel.getByRole("heading", { name: /^Registered connectors \(\d+\)$/ })).toBeVisible(
    {
      timeout: SHELL_TIMEOUT_MS,
    },
  );
  await expect(panel.getByRole("switch", { name: `${NAME} active` })).toBeVisible();
  const edit = panel.getByRole("button", { name: `Edit ${NAME}`, exact: true });
  await edit.hover();
  await expect(page.getByRole("tooltip").first()).toContainText(`Edit ${NAME}`);

  const add = panel.getByRole("button", { name: "Register a connector" });
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Register a connector" });
  await expect(dialog.getByLabel("Server URL")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();

  await edit.click();
  const form = page.getByRole("dialog", { name: `Edit ${NAME}` });
  await expect(form.getByLabel("Name")).toHaveValue(NAME);
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(edit).toBeFocused();
});

test("models and providers: Models first, Providers in the address, panels from the +", async ({
  page,
}) => {
  await page.goto("/admin/site/models");
  const panel = panelOf(page);
  const models = panel.getByRole("tab", { name: "Models" });
  await expect(models).toHaveAttribute("aria-selected", "true", { timeout: SHELL_TIMEOUT_MS });
  await expect(panel.getByRole("heading", { name: /^Models \(\d+\)$/ })).toBeVisible();

  await panel.getByRole("tab", { name: "Providers" }).click();
  await expect(page).toHaveURL(/[?&]tab=providers/);
  await expect(panel.getByRole("heading", { name: /^Providers \(\d+\)$/ })).toBeVisible();
  const add = panel.getByRole("button", { name: "Add a provider" }).first();
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Add a provider" });
  await expect(dialog.getByLabel("Kind")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.reload();
  await expect(panelOf(page).getByRole("tab", { name: "Providers" })).toHaveAttribute(
    "aria-selected",
    "true",
    { timeout: SHELL_TIMEOUT_MS },
  );
});
