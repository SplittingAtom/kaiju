import { expect, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { archiveProject, pageApi } from "./support/gate5.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-1210 (Shared Folders SF7, SF8): archiving and deleting a shared folder in use.
 *
 * Owner (KAIJU_USER, a Team admin), on a folder's Settings tab: the question lists the project that
 * has the folder; a second project gets it while the question is open, so confirming asks again with
 * both; archived, the folder stays on the project's page with its label and can't be attached; after
 * Unarchive it is deleted, which is offered because it is empty, and leaves the project.
 *
 * No model turn. Archives the projects it made, and the folder when a step failed.
 */
interface Made {
  readonly id: string;
}
interface Attached {
  readonly folders: readonly { readonly id: string }[];
}

test("a shared folder in use: archived, unarchived and deleted as confirmed", async ({
  chat,
  page,
}) => {
  const tag = Date.now().toString(36);
  const names = {
    one: `kobe-1210-p-${tag}`,
    two: `kobe-1210-q-${tag}`,
    brand: `kobe-1210-f-${tag}`,
  };
  const made: string[] = [];
  const make = async (body: Record<string, unknown>) => {
    const { json } = await pageApi<Made>(page, "POST", "/v1/projects", body);
    made.push(json.id);
    return json.id;
  };
  const attach = (project: string, folder: string) =>
    pageApi(page, "PUT", `/v1/projects/${project}/folders/${folder}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  try {
    const one = await make({ name: names.one });
    const two = await make({ name: names.two });
    const brand = await make({ name: names.brand, kind: "folder" });
    await attach(one, brand);

    await page.goto(`/me/folders/${brand}#settings`);
    const panel = panelOf(page);
    const archive = panel.getByRole("button", { name: "Archive…" });
    await archive.click({ timeout: SHELL_TIMEOUT_MS });
    const ask = page.getByRole("alertdialog", { name: `Archive ${names.brand}?` });
    const listed = ask.getByRole("list", { name: "Projects using this folder" });
    await expect(listed.getByText(names.one)).toBeVisible();

    // Cancel changes nothing and gives the focus back; the keyboard opens it again.
    await page.keyboard.press("Escape");
    await expect(archive).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(listed.getByText(names.one)).toBeVisible();

    await attach(two, brand);
    await ask.getByRole("button", { name: "Archive folder" }).click();
    await expect(ask.getByText("Where it is used has changed.", { exact: false })).toBeVisible();
    await expect(listed.getByText(names.two)).toBeVisible();
    await ask.getByRole("button", { name: "Archive folder" }).click();
    const unarchive = panel.getByRole("button", { name: "Unarchive…" });
    await expect(unarchive).toBeVisible({ timeout: SHELL_TIMEOUT_MS });

    await page.goto(`/me/projects/${one}`);
    await expect(panel.getByRole("link", { name: names.brand })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await expect(panel.getByText("(archived)", { exact: false }).first()).toBeVisible();

    await page.goto(`/me/folders/${brand}#settings`);
    await unarchive.click({ timeout: SHELL_TIMEOUT_MS });
    await page.getByRole("button", { name: "Unarchive folder" }).click();
    await expect(archive).toBeVisible({ timeout: SHELL_TIMEOUT_MS });

    await panel.getByRole("button", { name: "Delete…" }).click();
    const last = page.getByRole("alertdialog", { name: `Delete ${names.brand} for good?` });
    await expect(last.getByText(names.two)).toBeVisible();
    await last.getByRole("button", { name: "Delete folder" }).click();
    await expect(page).toHaveURL(/\/me\/folders$/, { timeout: SHELL_TIMEOUT_MS });
    made.splice(made.indexOf(brand), 1);
    const left = await pageApi<Attached>(page, "GET", `/v1/projects/${one}/folders`);
    expect(left.json.folders).toEqual([]);
  } finally {
    for (const id of made) await archiveProject(page, id);
  }
});
