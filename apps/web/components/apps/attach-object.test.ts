import { describe, expect, it } from "vitest";
import { ATTACH_OBJECT_META_KEY } from "../../lib/apps/app-items";
import { appMessageOf } from "../../lib/apps/host-bridge";
import { createChatApi } from "../../lib/chat/api";
import { NEW_DRAFT } from "../../lib/chat/attachments";
import { artifactsOfDraft } from "../../lib/chat/context-starters";
import { ChatSession } from "../../lib/chat/session";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { applyAppMessage } from "./use-app-composer";

/**
 * KOBE-1002: a picker's `ui/message` with the `composer.attachObject` hook gives an object chip
 * whose connector is the app's own (never one the app names), and that chip is a context-starter
 * artifact with the picker's describe and sample calls.
 */
const CONNECTOR = "11111111-1111-4111-8111-111111111111";

function session() {
  const fake = new FakeKaiju();
  return new ChatSession({ teamId: fake.teamId, api: createChatApi(fake.teamId, fake.fetch) });
}

const LINK = {
  type: "resource_link",
  uri: "catalyst://lakehouse/mlb/lahman/batting",
  name: "mlb.lahman.batting",
  _meta: {
    "io.kaiju/item-kind": "table",
    [ATTACH_OBJECT_META_KEY]: {
      ref: "mlb.lahman.batting",
      describe: { tool: "describe_table", arguments: { table: "mlb.lahman.batting" } },
      sample: { tool: "sample_rows", arguments: { table: "mlb.lahman.batting", limit: 20 } },
      connectorId: "22222222-2222-4222-8222-222222222222",
    },
  },
};
const content = [LINK];

describe("composer.attachObject (KOBE-1002)", () => {
  it("the app's connector and the picker's calls reach the artifact", () => {
    const s = session();
    const { connectorId: _named, ...hook } = LINK._meta[ATTACH_OBJECT_META_KEY];
    const valid = [{ ...LINK, _meta: { ...LINK._meta, [ATTACH_OBJECT_META_KEY]: hook } }];
    expect(applyAppMessage(s, NEW_DRAFT, appMessageOf(valid), "Lakehouse Picker", CONNECTOR)).toBe(
      true,
    );
    const items = s.appItems.forDraft(NEW_DRAFT);
    expect(items[0]?.connectorId).toBe(CONNECTOR);
    expect(artifactsOfDraft({ files: [], mentions: [], items })).toEqual([
      {
        kind: "object",
        connectorId: CONNECTOR,
        objectKind: "table",
        ref: "mlb.lahman.batting",
        name: "mlb.lahman.batting",
        describe: { tool: "describe_table", arguments: { table: "mlb.lahman.batting" } },
        sample: { tool: "sample_rows", arguments: { table: "mlb.lahman.batting", limit: 20 } },
      },
    ]);
  });

  it("a connector named by the app is refused with the hook (the chip stays, by name only)", () => {
    const s = session();
    applyAppMessage(s, NEW_DRAFT, appMessageOf(content), "Lakehouse Picker", CONNECTOR);
    const items = s.appItems.forDraft(NEW_DRAFT);
    expect(items[0]?.attach).toBeUndefined();
    expect(artifactsOfDraft({ files: [], mentions: [], items })).toEqual([
      {
        kind: "object",
        connectorId: CONNECTOR,
        objectKind: "table",
        ref: "mlb.lahman.batting",
        name: "mlb.lahman.batting",
      },
    ]);
  });

  it("without a connector (a drop, a sent message's references) it is no artifact", () => {
    const s = session();
    applyAppMessage(s, NEW_DRAFT, appMessageOf(content), "Lakehouse Picker");
    expect(
      artifactsOfDraft({ files: [], mentions: [], items: s.appItems.forDraft(NEW_DRAFT) }),
    ).toEqual([]);
  });
});
