"use client";

import { copyConnectorSkill } from "../../lib/skills/drafts-api";
import { getConnectorSkillOptouts, type CatalogDetail } from "../../lib/skills/catalog-api";
import { Button, Section } from "../ui/console";
import { MutationStatus } from "../admin/error-notice";
import { ResourceView } from "../admin/parts";
import { useMutation, useResource } from "../admin/use-resource";
import { useNavigate } from "../shell/use-navigate";
import { visibleText } from "../../lib/admin/visible-text";
import { draftHref } from "./draft-href";

const workspaces = (n: number) => `${n} Workspace${n === 1 ? "" : "s"}`;

/**
 * "Turned off in N Workspaces" with their names (KOBE-1027, spec mcp-skills §9): shown to Site
 * admins only; the server refuses everyone else.
 */
function TurnedOffIn({
  connectorId,
  skillId,
}: {
  readonly connectorId: string;
  readonly skillId: string;
}) {
  const { state } = useResource(() => getConnectorSkillOptouts(connectorId, skillId));
  return (
    <ResourceView state={state} label="Workspaces that turned it off">
      {(data) =>
        data.count === 0 ? (
          <p className="text-sm text-console-muted">No Workspace turned this skill off.</p>
        ) : (
          <details>
            <summary>Turned off in {workspaces(data.count)}</summary>
            <ul aria-label="Workspaces that turned this skill off" className="list-disc pl-5">
              {data.workspaces.map((w) => (
                <li key={w.id}>{visibleText(w.name)}</li>
              ))}
            </ul>
          </details>
        )
      }
    </ResourceView>
  );
}

/**
 * A connector skill's part of its Catalog page (KOBE-1020, Skills over MCP MS-1): where it comes
 * from, why there is no Install (it follows its connector), and Copy to Workbench for admins, a
 * detached editable draft that records its origin and never updates.
 */
export function ConnectorSkillSection({
  detail,
  teamId,
}: {
  readonly detail: CatalogDetail;
  readonly teamId: string;
}) {
  const mutation = useMutation();
  const navigate = useNavigate();
  if (!detail.connector) return null;
  return (
    <Section title="From a connector" level={2}>
      <p>
        This skill comes from the connector <strong>{visibleText(detail.connector.name)}</strong>.
        It is installed wherever that connector is on, and updates when a Site admin approves a new
        version.
      </p>
      {detail.canSeeOptouts && (
        <TurnedOffIn connectorId={detail.connector.id} skillId={detail.id} />
      )}
      {detail.upstream && (
        <p className="text-sm text-console-muted">
          Upstream <code>{detail.upstream.uri}</code>
        </p>
      )}
      {detail.canCopyToWorkbench && (
        <>
          <p className="text-sm text-console-muted">
            Copy to Workbench makes a private draft you can edit. The copy never updates from the
            connector.
          </p>
          <Button
            disabled={mutation.pending}
            onClick={() =>
              void mutation.run(async () => {
                const res = await copyConnectorSkill(teamId, detail.id);
                if (res.ok) navigate(draftHref(res.data.id));
                return res;
              })
            }
          >
            Copy to Workbench
          </Button>
          <MutationStatus error={mutation.error} notice={null} />
        </>
      )}
    </Section>
  );
}
