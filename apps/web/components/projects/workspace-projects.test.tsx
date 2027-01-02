// @vitest-environment happy-dom
/** KOBE-1203: an open page follows a project whose save mode is switched, without a Files panel. */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, expect, it } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { WorkspaceEventFeed } from "../../lib/files/workspace-events";
import { must } from "../../lib/testing/must";
import { useWorkspaceProjects, WorkspaceProjectsProvider } from "./workspace-projects";

afterEach(cleanup);

function Writable() {
  const ctx = useWorkspaceProjects();
  const ensure = ctx?.ensure;
  useEffect(() => ensure?.(), [ensure]);
  return <p>{`${ctx?.status}: ${[...(ctx?.writable ?? [])].join(", ")}`}</p>;
}

it("reads the projects again when the Workspace's projects changed", async () => {
  const fake = new FakeKaiju();
  fake.addDirectProject("Notes");
  const events = new WorkspaceEventFeed({
    spreadMs: 0,
    teamId: fake.teamId,
    eventSource: () => fake.workspaceEvents.connect(),
    debounceMs: 0,
  });
  render(
    <WorkspaceProjectsProvider teamId={fake.teamId} fetchFn={fake.fetch} events={events}>
      <Writable />
    </WorkspaceProjectsProvider>,
  );
  await screen.findByText("ready: notes");
  await waitFor(() => expect(fake.workspaceEvents.open).toBe(1));
  must(fake.projects[0])["save_mode"] = "review";
  act(() => fake.workspaceEvents.bump("projects"));
  await screen.findByText("ready:");
  const reads = () => fake.requests.filter((r) => r.path.startsWith("/v1/projects?")).length;
  const before = reads();
  act(() => fake.workspaceEvents.bump("files"));
  await new Promise((r) => setTimeout(r, 20));
  expect(reads()).toBe(before);
  cleanup();
  expect(fake.workspaceEvents.open).toBe(0);
});
