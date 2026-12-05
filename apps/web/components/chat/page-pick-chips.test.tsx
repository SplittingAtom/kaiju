// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PagePickStore } from "../../lib/chat/page-picks";
import type { ChatSession } from "../../lib/chat/session";
import { ChatSessionContext } from "./kaiju-runtime";
import { PagePickChips } from "./page-pick-chips";

afterEach(cleanup);

/** KOBE-889: the chip row is a list; its items carry no bullet beside the chip. */
it("renders the picked elements as a list without markers", () => {
  const picks = new PagePickStore();
  picks.attach("t1");
  picks.add("<button> in index.html, line 4");
  const session = { pagePicks: picks } as unknown as ChatSession;
  render(
    <ChatSessionContext.Provider value={session}>
      <PagePickChips draft="t1" />
    </ChatSessionContext.Provider>,
  );
  const list = screen.getByRole("list", { name: "Picked elements" });
  expect(list.className.split(/\s+/)).toContain("list-none");
});
