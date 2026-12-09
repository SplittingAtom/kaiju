// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CheckStatus } from "../../lib/admin/api/summary";
import { StatusMark, SystemHealthTile } from "./system-health-tile";

// KOBE-948: the tile shows Not configured, and a status it does not know as Unknown.

afterEach(cleanup);

describe("SystemHealthTile", () => {
  it("shows a not configured check as Not configured", () => {
    render(
      <SystemHealthTile
        d={{
          status: "green",
          checks: [
            {
              id: "mail",
              title: "Mail",
              status: "not_configured",
              label: "No mail server configured",
            },
          ],
        }}
      />,
    );
    expect(screen.getByText("Not configured")).toBeTruthy();
    expect(screen.getByText("Mail: No mail server configured")).toBeTruthy();
  });

  it("falls back to Unknown for a status from a newer or older server", () => {
    render(<StatusMark status={"purple" as CheckStatus} />);
    expect(screen.getByText("Unknown")).toBeTruthy();
  });
});
