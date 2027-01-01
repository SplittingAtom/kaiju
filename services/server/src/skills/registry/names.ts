import { KAIJU_RESERVED_SKILL_NAMES, isKaijuSkillName } from "@kaiju/protocol";
import { sql, type KaijuDb, type KaijuTx } from "@kaiju/db";

/**
 * The Site's flat skill namespace (KOBE-332, SK24): catalog names are unique (the database's
 * `registry_skills_name_unique`), the names of Kaiju's first skills and those they had before the
 * rename (KOBE-833) are reserved for Kaiju (`registry_skills_kobe_names`), every later Kaiju skill
 * holds its name by its Catalog row (KOBE-1186, {@link isKaijuOwnedName}), and near names are a typosquat
 * hint for reviewers, never a block.
 */

const RESERVED: ReadonlySet<string> = new Set(KAIJU_RESERVED_SKILL_NAMES);

export function isReservedName(name: string): boolean {
  return RESERVED.has(name);
}

/**
 * Whether `name` belongs to one of Kaiju's own skills: always reserved, or the name of a Catalog
 * skill Kaiju published. No new Workspace, personal or Catalog skill may take it.
 */
export async function isKaijuOwnedName(db: KaijuDb | KaijuTx, name: string): Promise<boolean> {
  if (isKaijuSkillName(name)) return true;
  const { rows } = await db.execute(sql`
    SELECT 1 FROM registry_skills WHERE name = ${name} AND publisher = 'kaiju'`);
  return rows.length > 0;
}

/** Levenshtein distance (names are at most 64 characters). */
export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row.push(Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost));
    }
    prev = row;
  }
  return prev[b.length] ?? 0;
}

/** The name without separators: `sales-report`, `salesreport` and `sales_report` are one. */
const squash = (name: string) => name.replace(/[-_]/g, "");

/** Edits allowed before a name stops looking like another: 1 for short names, else 2. */
const allowance = (a: string, b: string) => (Math.max(a.length, b.length) <= 5 ? 1 : 2);

/** The names in `existing` that look like `name` (sorted), never `name` itself. */
export function similarNames(name: string, existing: readonly string[]): string[] {
  const mine = squash(name);
  return existing
    .filter(
      (other) =>
        other !== name &&
        (squash(other) === mine || editDistance(name, other) <= allowance(name, other)),
    )
    .sort();
}
