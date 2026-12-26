import {
  contextStarterMemberSchema,
  contextStartersResponseSchema,
  dictationModeSchema,
  listNotificationsResponseSchema,
  listSchedulesResponseSchema,
  markNotificationsReadResponseSchema,
  projectCheckoutsResponseSchema,
  uiPreferencesResponseSchema,
} from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { FakeKaiju } from "../fake-kaiju";
import { call, expectContract } from "./contract";

describe("fake account area: answers parse with the protocol (KOBE-717)", () => {
  it("preferences, notifications, schedules and checkouts", async () => {
    const fake = new FakeKaiju();
    fake.preferences = { threads_share: 0.3 };
    await expectContract(fake, uiPreferencesResponseSchema, "GET", "/v1/me/preferences");
    await expectContract(fake, uiPreferencesResponseSchema, "PUT", "/v1/me/preferences", {
      threads_share: 0.4,
    });
    await expectContract(fake, listNotificationsResponseSchema, "GET", "/v1/notifications");
    await expectContract(
      fake,
      markNotificationsReadResponseSchema,
      "POST",
      "/v1/notifications/read",
    );
    await expectContract(fake, listSchedulesResponseSchema, "GET", "/v1/schedules");
    await expectContract(fake, projectCheckoutsResponseSchema, "GET", "/v1/me/checkouts");
  });

  it("the composer's dictation mode (KOBE-1070)", async () => {
    const fake = new FakeKaiju();
    await expectContract(fake, dictationModeSchema, "GET", "/v1/dictation");
    fake.dictationMode = {
      ...(fake.dictationMode as object),
      provider: "site_model",
      model_label: "Whisper",
    };
    await expectContract(fake, dictationModeSchema, "GET", "/v1/dictation");
  });

  it("context starters and the member's hide (KOBE-1002)", async () => {
    const fake = new FakeKaiju();
    fake.contextStarterMember = { hidden: false, active: true };
    await expectContract(fake, contextStarterMemberSchema, "GET", "/v1/team/context-starters/hide");
    await expectContract(
      fake,
      contextStarterMemberSchema,
      "PUT",
      "/v1/team/context-starters/hide",
      {
        hidden: true,
      },
    );
    for (const stage of ["template", "model"]) {
      await expectContract(fake, contextStartersResponseSchema, "POST", "/v1/context-starters", {
        agentId: null,
        artifacts: [{ kind: "workspace_file", path: "data/q3.csv" }],
        stage,
      });
    }
  });

  it("fails on a deliberate drift", async () => {
    const fake = new FakeKaiju();
    const { body } = await call(fake, "GET", "/v1/notifications");
    const { unread_count: _count, ...drifted } = body as Record<string, unknown>;
    expect(listNotificationsResponseSchema.safeParse({ ...drifted, unreadCount: 0 }).success).toBe(
      false,
    );
  });
});
