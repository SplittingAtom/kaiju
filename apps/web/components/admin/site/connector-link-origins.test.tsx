// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connector } from "../../../lib/admin/api/site/connectors";
import { LinkOriginsSection } from "./connector-link-origins";

/** KOBE-656: a connector's app link allowlist, next to its app templates. */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CONNECTOR = {
  id: "11111111-1111-4111-8111-111111111111",
  linkOrigins: ["https://docs.example.com"],
} as unknown as Connector;

describe("LinkOriginsSection", () => {
  it("shows the list and saves one origin per line, showing the server's normalised list", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({ origins: ["https://docs.example.com", "https://*.app.example.com"] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    render(<LinkOriginsSection connector={CONNECTOR} />);
    const field = screen.getByLabelText(/Allowed origins/) as HTMLTextAreaElement;
    expect(field.value).toBe("https://docs.example.com");
    await userEvent.type(field, "\n\n https://*.App.example.com ");
    await userEvent.click(screen.getByRole("button", { name: "Save app links" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved."));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/v1/site/connectors/${CONNECTOR.id}/link-origins`);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({
      origins: ["https://docs.example.com", "https://*.App.example.com"],
    });
    expect(field.value).toBe("https://docs.example.com\nhttps://*.app.example.com");
  });

  it("says why a list was not saved", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "invalid_request", message: "Send origins: no path." }), {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
    );
    render(<LinkOriginsSection connector={CONNECTOR} />);
    await userEvent.click(screen.getByRole("button", { name: "Save app links" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Not saved/));
  });
});
