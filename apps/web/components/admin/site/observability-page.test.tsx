// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSite, stubApi } from "../testing";
import { ObservabilityPage } from "./observability-page";

/** Site console → System → Observability (KOBE-643). */
const SETTING = {
  locked: false,
  source: "site",
  enabled: true,
  endpoint: "http://otel.lan:4318",
  captureContent: false,
  headers: { source: "site", names: ["Authorization"] },
  exporting: true,
  headersUnavailable: false,
  helmEndpoint: null,
  allowedEgress: [{ cidr: "192.168.1.0/24", ports: [4318] }],
  canStoreHeaders: true,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Observability page", () => {
  it("shows the setting with header names only, and saves new headers write-only", async () => {
    const calls = stubApi({
      "GET /v1/site/tracing": [200, SETTING],
      "PUT /v1/site/tracing": [200, { ...SETTING, captureContent: true }],
    });
    renderSite(<ObservabilityPage />);
    expect(await screen.findByText(/Auth headers set here: Authorization/)).toBeTruthy();
    expect(screen.getByText("192.168.1.0/24 on 4318")).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/Capture content/));
    await user.type(screen.getByLabelText(/Auth headers/), "Authorization=Bearer new-secret");
    await user.click(screen.getByRole("button", { name: "Save tracing" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({
      enabled: true,
      endpoint: "http://otel.lan:4318",
      captureContent: true,
      headers: "Authorization=Bearer new-secret",
    });
    await waitFor(() =>
      expect((screen.getByLabelText(/Auth headers/) as HTMLTextAreaElement).value).toBe(""),
    );
  });

  it("keeps headers when the field is left empty, and reports Test connection", async () => {
    const calls = stubApi({
      "GET /v1/site/tracing": [200, SETTING],
      "POST /v1/site/tracing/test": [
        200,
        {
          test: {
            ok: false,
            outcome: "unauthorized",
            status: 401,
            message: "The collector refused the credentials: check the auth headers.",
            durationMs: 12,
          },
        },
      ],
    });
    renderSite(<ObservabilityPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Test connection" }));
    expect(await screen.findByText(/refused the credentials/)).toBeTruthy();
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({ endpoint: "http://otel.lan:4318" });
  });

  it("is read-only while Helm locks tracing", async () => {
    stubApi({ "GET /v1/site/tracing": [200, { ...SETTING, locked: true, source: "helm" }] });
    renderSite(<ObservabilityPage />);
    expect(await screen.findByText("Set by Helm")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save tracing" })).toBeNull();
    expect((screen.getByLabelText(/Endpoint/) as HTMLInputElement).disabled).toBe(true);
  });
});
