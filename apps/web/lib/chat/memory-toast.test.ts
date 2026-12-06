// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  announceReviewChanged,
  defaultDestination,
  destinationsFor,
  onReviewChanged,
  toastTitle,
} from "./memory-toast";

describe("toastTitle (KOBE-900)", () => {
  it("says one or many", () => {
    expect(toastTitle(1)).toBe("New memory discovered");
    expect(toastTitle(3)).toBe("3 new memories discovered");
  });
});

describe("destinationsFor", () => {
  it("lists the allowed scopes in order with the shared labels, then Discard", () => {
    const options = destinationsFor({ allowedScopes: ["team", "user", "portable"] }, true);
    expect(options.map((o) => o.label)).toEqual([
      "Only in this workspace",
      "All my workspaces",
      "Workspace memories",
      "Discard",
    ]);
    expect(options.some((o) => o.proposes)).toBe(false);
  });

  it("offers only what the server allows (an inferred fact stays personal)", () => {
    expect(destinationsFor({ allowedScopes: ["user"] }, true).map((o) => o.value)).toEqual([
      "user",
      "discard",
    ]);
  });

  it("proposes Workspace memories for someone who doesn't curate", () => {
    const team = destinationsFor({ allowedScopes: ["user", "team"] }, false).find(
      (o) => o.value === "team",
    );
    expect(team).toEqual({
      value: "team",
      label: "Workspace memories (ask a curator)",
      proposes: true,
    });
  });
});

describe("defaultDestination", () => {
  it("starts on the suggested scope", () => {
    expect(
      defaultDestination({ scope: "portable", allowedScopes: ["portable", "user"] }, false),
    ).toBe("portable");
    expect(defaultDestination({ scope: "team", allowedScopes: ["team", "user"] }, true)).toBe(
      "team",
    );
  });

  it("never starts on a proposal", () => {
    expect(defaultDestination({ scope: "team", allowedScopes: ["team", "user"] }, false)).toBe(
      "user",
    );
    // An update of a Workspace memory can only go there: proposing is the one way to keep it.
    expect(defaultDestination({ scope: "team", allowedScopes: ["team"] }, false)).toBe("team");
  });
});

describe("review changed", () => {
  it("tells listeners which thread changed", () => {
    const on = vi.fn();
    const off = onReviewChanged(on);
    announceReviewChanged("t1");
    off();
    announceReviewChanged("t2");
    expect(on).toHaveBeenCalledTimes(1);
    expect(on).toHaveBeenCalledWith("t1");
  });
});
