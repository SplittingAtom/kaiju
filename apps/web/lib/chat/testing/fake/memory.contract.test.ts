import { memoryDocDetailSchema, memorySearchResponseSchema } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { FakeKaiju } from "../fake-kaiju";
import { call, expectContract } from "./contract";

const DOC = "00000000-0000-4000-8000-000000000123";

describe("fake memory area: answers parse with the protocol (KOBE-717)", () => {
  it("restores a memory document", async () => {
    const fake = new FakeKaiju();
    await expectContract(fake, memoryDocDetailSchema, "POST", `/v1/memory/${DOC}/restore`, {
      version: 2,
    });
  });

  it("searches note paths (KOBE-1059)", async () => {
    const fake = new FakeKaiju();
    const project = fake.addProject("Apollo");
    fake.memoryNotes.push(
      { id: DOC, scope: "user", path: "topics/plan.md", content: "x" },
      {
        id: "00000000-0000-4000-8000-000000000124",
        scope: "project",
        projectId: project,
        path: "plan-b.md",
        content: "y",
      },
    );
    await expectContract(fake, memorySearchResponseSchema, "GET", "/v1/memory/search?q=plan");
  });

  it("fails on a deliberate drift", async () => {
    const { body } = await call(new FakeKaiju(), "POST", `/v1/memory/${DOC}/restore`, {});
    expect(
      memoryDocDetailSchema.safeParse({ ...(body as object), scope: "everyone" }).success,
    ).toBe(false);
  });
});
