import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import { isManifestPath, KAIJU_SKILL_NAMES } from "@kaiju/protocol";
import { KAIJU_SKILL_NAMES as DB_KAIJU_SKILL_NAMES } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import { KaijuPackageError, loadKaijuPackages, readKaijuPackage } from "./kaiju-packages.js";
import { compareSemver } from "./semver.js";
import { sha256Hex } from "./storage.js";

/**
 * The Kaiju skill versions published before the skills moved to the KaijuSiteSkills repository
 * (KOBE-1187), by name and semver, with their bytes (KOBE-317, review S5). **Never edit a line.** A
 * Site that holds a version refuses other bytes under it (kaiju-seed.ts `version_reused`). Later
 * versions need no line: that repository's pull request check refuses changed files under an
 * unchanged version (`repo-rules.ts`).
 */
const PUBLISHED: Record<string, Record<string, { runtime: string; package: string }>> = {
  "data-analysis": {
    "1.0.0": {
      runtime: "ca616d138484673b4e44d30b80fefbad6054ddd502d9d9903e3ddaf1a30364cb",
      package: "d996440a667e8af726f13b0cca72ecab611e1a020cfc6feefe171f95587746e3",
    },
    "1.1.0": {
      runtime: "ca616d138484673b4e44d30b80fefbad6054ddd502d9d9903e3ddaf1a30364cb",
      package: "0f794e60d870a9ed737c45acb211d192ad5a69f7c642479964cb8b25d180608e",
    },
  },
  charts: {
    "1.0.0": {
      runtime: "6763bc70d0c5520684484b65a4c79fad26d72f14b5cb54ef8de98e978837198f",
      package: "75253531719219817620ef28dad9bd1b59525efb9fd2a74cca2488ee83f73310",
    },
    "1.1.0": {
      runtime: "6763bc70d0c5520684484b65a4c79fad26d72f14b5cb54ef8de98e978837198f",
      package: "9b97c3057808adb311c4c954ddd46da21d36d7501e99a187defb9d842f8d9de3",
    },
  },
  docx: {
    "1.0.0": {
      runtime: "b778622cc009f1a871aea325e14cbc5cf25ca3a2b99638d0806f648a33490b53",
      package: "e9be33a6714640c488bd77ea170fdff3a0c430c26a6b8008e08187c039b66b5f",
    },
    "1.1.0": {
      runtime: "b778622cc009f1a871aea325e14cbc5cf25ca3a2b99638d0806f648a33490b53",
      package: "dbdf7729b2d053c7ccc47fcdb72ec6f93ed0ad8623ed5512191d319afe8d1926",
    },
  },
  pdf: {
    "1.0.0": {
      runtime: "c9f0565f3b800856bccfa222a2634f84978d7b61bddcc6948be5a328f5823628",
      package: "7fcb96529d9e5acdcdd274da9ca6a1c0493f41d0f93a521005661d5978df5b62",
    },
    "1.1.0": {
      runtime: "c9f0565f3b800856bccfa222a2634f84978d7b61bddcc6948be5a328f5823628",
      package: "d259e79823f8b5b7c03954dab47051c622306d5ee4d8ec3754a792d0db011342",
    },
  },
  xlsx: {
    "1.0.0": {
      runtime: "223e931984da44638277a682948c5602a35f9406b7f7d97751bcce5f3ed56a32",
      package: "cb090f9141f04e088b680dfd2aaae17211831bccde5b54a63b3903c315450f69",
    },
    "1.1.0": {
      runtime: "223e931984da44638277a682948c5602a35f9406b7f7d97751bcce5f3ed56a32",
      package: "74c68d39f0c83d0e50d1cd5919d6e93034f3e635a16a7760e99cba985bf87836",
    },
  },
  "code-review": {
    "1.0.0": {
      runtime: "1dafd860ab601ec3de3076ee33824896fea60914e00384f5195b86ad8d5d4f81",
      package: "4e5d9fd34c09b6b76601c3c635b985b7cf5881bd22b9283b2ed2162144f72753",
    },
    "1.1.0": {
      runtime: "1dafd860ab601ec3de3076ee33824896fea60914e00384f5195b86ad8d5d4f81",
      package: "5c3f4b1358fab068d84cd39da3bf9e1027dd32f1bd860a0f98615b4c99a1689a",
    },
  },
  "skill-creator": {
    "1.0.0": {
      runtime: "edc6a1a909b6b85801a48a4f9fbd305e8c4c1044915d3353ba93f1450aafd7ec",
      package: "05b240a4aa419c924a3be770f1952ec83a6731e5c072e19f251cf2059dae5aa6",
    },
    "1.1.0": {
      runtime: "ecc8c31c7980eb49ccc1f74645feb358eeb67068eede450c672a05a25841bcd6",
      package: "1ff17aa2a178cf2c6ff3731e09951ca0d16e782a6c361e9ead949c7a380c6860",
    },
    "1.2.0": {
      runtime: "391af382e4841a621515dc3632d0151da15f4251c984b8950e7f535b77ba7e15",
      package: "4e719e33003b019a95ff293c302fca3879b3599ca639d2615e8806dc025599d0",
    },
    "1.3.0": {
      runtime: "b38a1154d4bc65a1489c392cecfa6ba5d6883cf26bd40775f1ff55e9887bd374",
      package: "8c8f05fa8eb0d04c262eb6a2260cbbec1d9d0eb3a9645a228783a1c33c52d39c",
    },
    "1.4.0": {
      runtime: "29de084102c602ed2c73cb751740939cd646fc13d46c44005afc64dba84c41c0",
      package: "f968ce91a814d748a34d2e2e42f15e0627e8331feb2133f5479f94da9a87856f",
    },
  },
  // Published as kobe-guide (KOBE-620); KOBE-833 renamed the catalog skill (migration 0263), which
  // keeps this version as history next to kaiju-guide's.
  "kobe-guide": {
    "1.0.0": {
      runtime: "1e0cb2f5361a760c0ac4d4ec37f92ed6d3c77f4b0e3714b6c92e0eef57d877de",
      package: "ee3440a8e9ce7fdc7acc8346a23d6e2c7caaa9e731245bda0cb833b8601c5a88",
    },
  },
  // KOBE-1034: the Agent builder's skill, new in this release.
  "agent-creator": {
    "1.0.0": {
      runtime: "ce17a54f9f5fd300984249b8d60ec546ee8c74ce310c0fa6a6cdc7591640cc1e",
      package: "3b0a952dec8fa0cee0526cd773cdde19fa70dfe2091f3367703a86a4c4e7116a",
    },
    // KOBE-1045: reread on the turn's notice of the user's changes.
    "1.1.0": {
      runtime: "e7587c6cd19c0217e0e1790e64a0af692dd0695bcf2b56cbca74765b9d9019b7",
      package: "483deb6ada231086e5280199dfe75a420a10b9074c91db3eb93f93ebcb8c3bf8",
    },
  },
  // 1.1.0, above kobe-guide's 1.0.0, so a Site whose renamed skill holds that version takes it.
  "kaiju-guide": {
    "1.1.0": {
      runtime: "5da4919d03438a8ea5aa2875887f5cde8ce242ad6feb7a04dcd6a900ca6cfa1f",
      package: "b455ad30284658042bb9914940a4ea87011c4d1a38ce1252aaaf6262ea30af64",
    },
  },
};

describe("the Kaiju package set (KOBE-317)", () => {
  it("holds the former built-ins, kaiju-guide and agent-creator (KOBE-620, KOBE-833, KOBE-1034), each named like its directory", async () => {
    const set = await loadKaijuPackages();
    expect(set.map((p) => p.name)).toEqual(expect.arrayContaining([...KAIJU_SKILL_NAMES]));
    expect([...DB_KAIJU_SKILL_NAMES]).toEqual([...KAIJU_SKILL_NAMES]);
    for (const p of set) {
      expect(p.manifest).toMatchObject({ name: p.name, license: "Apache-2.0" });
      expect(p.bundle.description.length).toBeGreaterThan(0);
    }
  });

  it("sends sandboxes the skill's own files, without the manifest: the built-in's content", async () => {
    for (const p of await loadKaijuPackages()) {
      const runtime = Object.keys(unzipSync(p.bundle.zip));
      expect(runtime).toContain("SKILL.md");
      expect(runtime.filter(isManifestPath)).toEqual([]);
      expect(
        Object.keys(unzipSync(p.bundle.packageZip ?? new Uint8Array())).filter(isManifestPath),
      ).toHaveLength(1);
    }
  });

  it("never ships other bytes under a published version, nor an older version", async () => {
    for (const p of await loadKaijuPackages()) {
      const versions = PUBLISHED[p.name] ?? {};
      const newest = Object.keys(versions).sort(compareSemver).at(-1);
      if (newest !== undefined)
        expect(compareSemver(p.semver, newest), p.name).toBeGreaterThanOrEqual(0);
      const published = versions[p.semver];
      if (published)
        expect(
          { runtime: sha256Hex(p.bundle.zip), package: p.bundle.packageHash },
          `${p.name}@${p.semver} changed its bytes: raise its version instead`,
        ).toEqual(published);
    }
  });

  it("holds no local build litter (running a skill's scripts here leaves __pycache__)", async () => {
    for (const p of await loadKaijuPackages()) {
      const paths = Object.keys(unzipSync(p.bundle.packageZip ?? p.bundle.zip));
      expect(
        paths.filter((f) => /(^|\/)__pycache__\/|\.pyc$/.test(f)),
        `${p.name}: delete it`,
      ).toEqual([]);
    }
  });

  it("refuses a missing manifest, a renamed skill, a symlink and an empty set; any name loads (KOBE-1186)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "kaiju-packages-"));
    try {
      const skill = (name: string, md: string, manifest?: string) =>
        mkdir(path.join(dir, name), { recursive: true }).then(async () => {
          await writeFile(path.join(dir, name, "SKILL.md"), md);
          if (manifest) await writeFile(path.join(dir, name, "kaiju.skill.yaml"), manifest);
        });
      const md = (name: string) => `---\nname: ${name}\ndescription: "d"\n---\n# x\n`;
      const yaml = (name: string) =>
        `apiVersion: kobe.dev/skill/v1\nname: ${name}\nversion: 1.0.0\nsummary: s\n`;
      await skill("pdf", md("pdf"));
      await expect(readKaijuPackage(dir, "pdf")).rejects.toThrow(/the manifest is missing/);
      await skill("xlsx", md("other"), yaml("other"));
      await expect(readKaijuPackage(dir, "xlsx")).rejects.toThrow(/names other/);
      await skill("docx", md("docx"), yaml("docx"));
      await symlink("/etc/passwd", path.join(dir, "docx", "link"));
      await expect(readKaijuPackage(dir, "docx")).rejects.toThrow(KaijuPackageError);
      // One directory that is not a package refuses the set.
      await expect(loadKaijuPackages(dir)).rejects.toThrow(KaijuPackageError);
      const set = path.join(dir, "set");
      await mkdir(set);
      await expect(loadKaijuPackages(set)).rejects.toThrow(/it is empty/);
      await skill("set/tenth-skill", md("tenth-skill"), yaml("tenth-skill"));
      expect((await loadKaijuPackages(set)).map((p) => p.name)).toEqual(["tenth-skill"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("skill-creator proposes eval cases (KOBE-328 ac-2)", () => {
  it("asks for positive trigger cases and at least one negative one, with an example of each", async () => {
    const creator = (await loadKaijuPackages()).find((p) => p.name === "skill-creator");
    const md = new TextDecoder().decode(
      unzipSync(must(creator).bundle.zip)["SKILL.md"] ?? new Uint8Array(),
    );
    expect(md).toContain("evals/cases.yaml");
    expect(md).toMatch(/always at\s+least one near miss into a negative case/);
    expect(md).toContain("expect: { triggers: false }");
    expect(md).toContain("expect: { triggers: true");
  });
});

function must<T>(x: T | undefined): T {
  if (x === undefined) throw new Error("missing");
  return x;
}

describe("skill-creator works on the draft in Kaiju (KOBE-442 ac-4, KOBE-962 ac-3)", () => {
  const files = async () => {
    const creator = (await loadKaijuPackages()).find((p) => p.name === "skill-creator");
    const all = unzipSync(must(creator).bundle.zip);
    const text = (path: string) => new TextDecoder().decode(all[path] ?? new Uint8Array());
    return { creator: must(creator), text, all };
  };

  it("starts the draft early with the draft tools and never starts an eval itself", async () => {
    const { creator, text } = await files();
    expect(creator.semver).toBe("1.4.0");
    const md = text("SKILL.md");
    for (const tool of [
      "edit_skill_draft",
      "read_skill_draft",
      "test_skill_draft",
      "run_skill_draft_eval",
      "suggest_cases",
    ])
      expect(md).toContain(tool);
    expect(md).toMatch(/Start the draft early/);
    expect(md).toMatch(/without `draft_id`/);
    expect(md).toMatch(/stale_revision/);
    expect(md).toMatch(/never starts the eval/);
    expect(md).toMatch(/click \*\*Run\*\*/);
    expect(md).toContain("evals/cases.yaml");
    expect(md).toMatch(/Save version/);
    // The folder path stays the fallback for agents without the draft tools.
    expect(md).toContain("save_skill_draft");
    expect(md).toMatch(/Save skill to\s+Workbench/); // the manual fallback (/saveskill)
  });

  it("names no removed screen: no My skills editor, no admin console Skills page", async () => {
    const { all, text } = await files();
    for (const path of Object.keys(all)) {
      const body = text(path);
      expect(body, path).not.toMatch(/My skills/);
      expect(body, path).not.toMatch(/admin console/);
      expect(body, path).not.toMatch(/New skill/);
    }
  });
});

describe("agent-creator works on the agent draft in Kaiju (KOBE-1034)", () => {
  it("uses the agent draft tools, never publishes, and keeps widenings for the member's Confirm", async () => {
    const creator = (await loadKaijuPackages()).find((p) => p.name === "agent-creator");
    if (!creator) throw new Error("agent-creator missing");
    const files = unzipSync(creator.bundle.zip);
    const md = new TextDecoder().decode(files["SKILL.md"]);
    for (const tool of [
      "read_agent_draft",
      "edit_agent_draft",
      "edit_agent_scenarios",
      "test_agent_draft",
      "dry_run_agent_draft",
      "run_agent_scenarios",
      "run_agent_orbit",
      "read_agent_draft_usage",
      "compare_agent_models",
    ])
      expect(md, tool).toContain(tool);
    expect(md).toMatch(/never publish, assign,\s+propose or adopt/);
    expect(md).toMatch(/pending change/);
    expect(md).toMatch(/dangerous_from_chat/);
    expect(md).toMatch(/skill_not_saved/);
    expect(md).toMatch(/quoted_data/);
    expect(md).toContain('source: "conversation"');
    expect(Object.keys(files)).toContain("references/writing-guide.md");
  });
});
