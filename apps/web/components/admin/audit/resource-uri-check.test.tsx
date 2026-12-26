// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourceUriCheck, resourceUriHash } from "./resource-uri-check";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("checking a resource read against a URI (KOBE-1123, CR-9)", () => {
  it("hashes the URI in the browser exactly as the server does", async () => {
    const hash = await resourceUriHash("docs://a/readme.md");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const { createHash } = await import("node:crypto");
    expect(hash).toBe(createHash("sha256").update("docs://a/readme.md", "utf8").digest("hex"));
  });

  it("says the URI is not recorded, and whether a URI the admin types is this one", async () => {
    const hash = await resourceUriHash("docs://a/readme.md");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    render(<ResourceUriCheck uriSha256={hash} />);
    expect(screen.getByText(/The resource's URI is not recorded/)).toBeTruthy();
    const input = screen.getByRole("textbox", { name: "URI to compare" });
    await userEvent.type(input, "docs://a/readme.md");
    await userEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      "This event is a read of that URI.",
    );
    await userEvent.clear(input);
    await userEvent.type(input, "docs://a/other.md");
    await userEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      "Not this URI. URIs must match exactly, case included.",
    );
    // The URI never leaves the browser.
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
