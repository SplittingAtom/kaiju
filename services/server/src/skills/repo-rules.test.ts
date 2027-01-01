import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KAIJU_PACKAGES_DIR } from "./kaiju-packages.js";
import { checkSkillsRepo } from "./repo-rules.js";

/** KOBE-1187: what the Skills Repo's pull request check accepts and refuses. */
let root = "";
let base = "";
let head = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "kaiju-repo-rules-"));
  base = path.join(root, "base");
  head = path.join(root, "head");
  for (const dir of [base, head]) {
    await mkdir(dir);
    for (const name of ["charts", "pdf"])
      await cp(path.join(KAIJU_PACKAGES_DIR, name), path.join(dir, name), { recursive: true });
  }
});
afterEach(() => rm(root, { recursive: true, force: true }));

const edit = async (file: string, change: (text: string) => string) => {
  const at = path.join(head, file);
  await writeFile(at, change(await readFile(at, "utf8")));
};
const version = (to: string) => (yaml: string) => yaml.replace(/^version: .*$/m, `version: ${to}`);
const check = () => checkSkillsRepo(head, base);

describe("the Skills Repo check (KOBE-1187)", () => {
  it("accepts the skills Kaiju ships", async () => {
    expect((await checkSkillsRepo(KAIJU_PACKAGES_DIR)).problems).toEqual([]);
  });

  it("asks for a higher version when files changed, and accepts it", async () => {
    await edit("pdf/SKILL.md", (t) => `${t}\nMore.\n`);
    expect((await check()).problems).toEqual([
      "pdf: its files changed, so its version must be above 1.1.0 (it is 1.1.0)",
    ]);
    await edit("pdf/kaiju.skill.yaml", version("1.0.9"));
    expect((await check()).problems).toHaveLength(1);
    await edit("pdf/kaiju.skill.yaml", version("1.2.0"));
    const ok = await check();
    expect(ok.problems).toEqual([]);
    expect(ok.skills).toEqual(["charts 1.1.0: unchanged", "pdf 1.1.0 to 1.2.0: changed"]);
  });

  it("says what was added and removed", async () => {
    await cp(path.join(KAIJU_PACKAGES_DIR, "docx"), path.join(head, "docx"), { recursive: true });
    await rm(path.join(head, "pdf"), { recursive: true });
    expect(await check()).toMatchObject({
      problems: [],
      skills: [
        "charts 1.1.0: unchanged",
        "docx 1.1.0: new",
        "pdf: removed (installs that have it keep it)",
      ],
    });
  });

  it.each<[string, RegExp, () => Promise<unknown>]>([
    [
      "no manifest",
      /pdf: the manifest is missing/,
      () => rm(path.join(head, "pdf/kaiju.skill.yaml")),
    ],
    [
      "another name",
      /names other/,
      () =>
        edit("pdf/SKILL.md", (t) => t.replace("name: pdf", "name: other")).then(() =>
          edit("pdf/kaiju.skill.yaml", (t) => t.replace("name: pdf", "name: other")),
        ),
    ],
    ["a symlink", /not a regular file/, () => symlink("/etc/hosts", path.join(head, "pdf/hosts"))],
    [
      "a file beside the skills",
      /only skill directories/,
      () => writeFile(path.join(head, "notes.txt"), "x"),
    ],
    [
      "build litter",
      /__pycache__.*delete it/,
      async () => {
        await mkdir(path.join(head, "pdf/scripts/__pycache__"));
        await writeFile(path.join(head, "pdf/scripts/__pycache__/a.txt"), "x");
        await edit("pdf/kaiju.skill.yaml", version("1.2.0"));
      },
    ],
    [
      "a scan that blocks",
      /scanner blocks this skill/,
      async () => {
        await writeFile(path.join(head, "pdf/tool.exe"), "MZ\u0000binary");
        await edit("pdf/kaiju.skill.yaml", version("1.2.0"));
      },
    ],
  ])("refuses %s", async (_what, message, breakIt) => {
    await breakIt();
    const { problems } = await check();
    expect(problems.join("\n")).toMatch(message);
  });
});
