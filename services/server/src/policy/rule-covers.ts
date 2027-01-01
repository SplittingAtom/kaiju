import { isSaveRule, saveRuleTarget, type ArgPattern, type RuleCovers } from "@kaiju/protocol";
import { sql, type KaijuTx } from "@kaiju/db";

/**
 * What the allow rules and remembered approvals for `save_shared_files` cover, as the lists show it
 * (KOBE-1212): the folder's or project's name as it is now, read by the id the rule holds. Every
 * member of a Workspace may see its folders and projects (`viewableBy`), so a name tells a reader
 * of these lists nothing new. An id that is no longer there was deleted; ids are never used again,
 * so the rule can't come to cover another folder.
 */
interface RuleShape {
  readonly effect: string;
  readonly tool_glob: string;
  readonly arg_pattern: ArgPattern | null;
}

const targetOf = (rule: RuleShape) =>
  isSaveRule(rule) ? saveRuleTarget(rule.arg_pattern) : undefined;

export async function ruleCovers(
  tx: KaijuTx,
  teamId: string,
  rules: readonly RuleShape[],
): Promise<(rule: RuleShape) => RuleCovers | undefined> {
  const ids = rules.flatMap((r) => {
    const target = targetOf(r);
    return target === undefined || target === "all_folders" ? [] : [target.id];
  });
  const places = new Map<string, Extract<RuleCovers, { what: "place" }>>();
  if (ids.length > 0) {
    const res = await tx.execute<{ id: string; name: string; folder: boolean; archived: boolean }>(
      sql`SELECT id, name, kind = 'folder' AS folder, archived_at IS NOT NULL AS archived
            FROM projects
           WHERE team_id = ${teamId} AND id = ANY(${`{${[...new Set(ids)].join(",")}}`}::uuid[])`,
    );
    for (const { id, name, folder, archived } of res.rows) {
      places.set(id, { what: "place", id, kind: folder ? "folder" : "project", name, archived });
    }
  }
  return (rule) => {
    const target = targetOf(rule);
    if (target === undefined) return undefined;
    if (target === "all_folders") return { what: "all_folders" };
    return places.get(target.id) ?? { what: "deleted", id: target.id };
  };
}
