import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRoutes } from "../app-routes";
import { installFakeApi, makeFakeState, requestedPaths, type FakeApiState } from "../test/fake-api";
import { makeAuditEntry } from "../test/streams-fixtures";

const TOKEN_ID = "11111111-1111-4111-8111-aaaaaaaaaaaa";
const SHARE_ID = "22222222-2222-4222-8222-bbbbbbbbbbbb";
const STREAM_ID = "33333333-3333-4333-8333-cccccccccccc";
const DEVICE_ID = "44444444-4444-4444-8444-dddddddddddd";

function renderAudit(path = "/audit") {
  const router = createMemoryRouter(createAppRoutes({ sharingEnabled: false, aiEnabled: false }), {
    initialEntries: [path],
  });
  render(<RouterProvider router={router} />);
  return router;
}

const rowFor = (action: string) =>
  screen.getByText(action, { selector: "code" }).closest("tr") as HTMLElement;

describe("Audit log page", () => {
  let state: FakeApiState;
  let fetchMock: ReturnType<typeof installFakeApi>;

  beforeEach(() => {
    state = makeFakeState({
      audit: [
        makeAuditEntry({
          id: "e1",
          occurred_at: "2026-12-09T12:05:00.000Z",
          action: "token.create",
          actor_type: "owner_session",
          target_type: "owner_access_token",
          target_id: TOKEN_ID,
        }),
        makeAuditEntry({
          id: "e2",
          occurred_at: "2026-12-09T12:04:00.000Z",
          action: "share.accept",
          actor_type: "grantee",
          stream_id: STREAM_ID,
          target_type: "stream_share",
          target_id: SHARE_ID,
          ip: null,
          user_agent: null,
        }),
        makeAuditEntry({
          id: "e3",
          occurred_at: "2026-12-09T12:03:00.000Z",
          action: "device.pair",
          actor_type: "device",
          target_type: "device",
          target_id: DEVICE_ID,
        }),
        makeAuditEntry({
          id: "e4",
          occurred_at: "2026-12-09T12:02:00.000Z",
          action: "owner.login",
          actor_type: "owner_session",
          target_type: null,
          target_id: null,
          ip: null,
          user_agent: null,
        }),
        makeAuditEntry({
          id: "e5",
          occurred_at: "2026-12-09T12:01:00.000Z",
          action: "stream.messages.read",
          actor_type: "pat",
          stream_id: STREAM_ID,
          message_count: 3,
        }),
      ],
    });
    fetchMock = installFakeApi(state);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is linked from the nav and lists entries newest first", async () => {
    renderAudit("/");
    const link = await screen.findByRole("link", { name: "Audit" });
    expect(link).toHaveAttribute("href", "/audit");
    await userEvent.setup().click(link);

    const table = await screen.findByRole("table", { name: "Audit log entries, newest first" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent("token.create");
    expect(rows[0]).toHaveTextContent("You (signed in)");
    expect(rows[0]).toHaveTextContent("203.0.113.7");
    expect(rows[1]).toHaveTextContent("Person you shared with");
    expect(requestedPaths(fetchMock)).toContain("GET /v1/audit");
  });

  it("links targets to where they live and shows read counts", async () => {
    renderAudit();
    await screen.findByText("token.create");

    expect(
      within(rowFor("token.create")).getByRole("link", { name: /Access token/ }),
    ).toHaveAttribute("href", "/tokens");
    expect(within(rowFor("share.accept")).getByRole("link", { name: /Stream/ })).toHaveAttribute(
      "href",
      `/streams/${STREAM_ID}`,
    );
    expect(within(rowFor("device.pair")).getByRole("link", { name: /Device/ })).toHaveAttribute(
      "href",
      "/devices",
    );
    expect(rowFor("stream.messages.read")).toHaveTextContent("3 messages");
  });

  it("renders null ip, user agent and target as neutral text, not errors", async () => {
    renderAudit();
    await screen.findByText("owner.login");

    const grantee = rowFor("share.accept");
    expect(within(grantee).getByText("hidden")).toBeInTheDocument();
    expect(within(grantee).queryByText("203.0.113.7")).not.toBeInTheDocument();

    const login = rowFor("owner.login");
    expect(within(login).getAllByText("—")).toHaveLength(2);
    expect(within(login).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an empty state, and a different one when filters match nothing", async () => {
    state.audit = [];
    renderAudit();
    expect(await screen.findByText(/No audit entries yet/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  describe("filters", () => {
    it("applies filters to the URL and the request, with repeated keys", async () => {
      const user = userEvent.setup();
      const router = renderAudit();
      await screen.findByText("token.create");

      await user.type(screen.getByLabelText("Action"), "token.create, share.accept");
      await user.click(screen.getByLabelText("Personal access token"));
      await user.click(screen.getByLabelText("Person you shared with"));
      await user.click(screen.getByRole("button", { name: "Apply filters" }));

      await waitFor(() => {
        expect(router.state.location.search).toBe(
          "?action=token.create&action=share.accept&actor_type=pat&actor_type=grantee",
        );
      });
      await waitFor(() => {
        expect(requestedPaths(fetchMock)).toContain(
          "GET /v1/audit?action=token.create&action=share.accept&actor_type=pat&actor_type=grantee",
        );
      });
      expect(await screen.findByText("share.accept")).toBeInTheDocument();
      expect(screen.queryByText("device.pair")).not.toBeInTheDocument();
    });

    it("starts from the URL: inputs are filled and the loader sends the filters", async () => {
      renderAudit(
        `/audit?action=stream.messages.read&actor_type=pat&stream_id=${STREAM_ID}&from=2026-12-09T12:00:00.000Z`,
      );
      await screen.findByText("stream.messages.read");

      expect(screen.getByLabelText("Action")).toHaveValue("stream.messages.read");
      expect(screen.getByLabelText("Personal access token")).toBeChecked();
      expect(screen.getByLabelText("Device")).not.toBeChecked();
      expect(screen.getByLabelText("Stream ID")).toHaveValue(STREAM_ID);
      expect(screen.getByLabelText("From")).not.toHaveValue("");
      expect(screen.queryByText("token.create")).not.toBeInTheDocument();
      expect(
        requestedPaths(fetchMock).some(
          (p) =>
            p.startsWith(
              `GET /v1/audit?action=stream.messages.read&actor_type=pat&stream_id=${STREAM_ID}`,
            ) && p.includes("from=2026-12-09T12%3A00%3A00.000Z"),
        ),
      ).toBe(true);
    });

    it("clears filters", async () => {
      const user = userEvent.setup();
      const router = renderAudit("/audit?actor_type=pat");
      await screen.findByText("stream.messages.read");
      expect(screen.queryByText("token.create")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Clear" }));

      expect(await screen.findByText("token.create")).toBeInTheDocument();
      expect(router.state.location.search).toBe("");
    });

    it("says so when the filters match nothing and offers to clear them", async () => {
      const user = userEvent.setup();
      renderAudit("/audit?action=nothing.matches");

      expect(await screen.findByText(/No audit entries match these filters/)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Clear filters" }));
      expect(await screen.findByText("token.create")).toBeInTheDocument();
    });

    it("shows a 400 for an unknown actor type inline at that filter", async () => {
      renderAudit("/audit?actor_type=bogus");

      const message = await screen.findByText(/must be one of owner_session, pat, device, grantee/);
      expect(message).toHaveAttribute("id", "error-audit-actor_type");
      expect(screen.getByRole("group", { name: "Done by" })).toHaveAccessibleDescription(
        /must be one of/,
      );
      expect(screen.getByRole("alert")).toHaveTextContent("Fix the highlighted filters");
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    });

    it("shows from >= to at the From field and a bad stream id at Stream ID", async () => {
      renderAudit(
        "/audit?from=2026-12-09T12:00:00.000Z&to=2026-12-01T00:00:00.000Z&stream_id=not-a-uuid",
      );

      expect(await screen.findByText("must be strictly before to")).toBeInTheDocument();
      expect(screen.getByLabelText("From")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText("From")).toHaveAccessibleDescription(
        "must be strictly before to",
      );
      expect(screen.getByLabelText("Stream ID")).toHaveAccessibleDescription("must be a UUID");
      expect(screen.getByLabelText("To")).not.toHaveAttribute("aria-invalid");
    });
  });

  describe("pagination", () => {
    beforeEach(() => {
      state.audit = Array.from({ length: 60 }, (_, i) =>
        makeAuditEntry({
          id: `row-${String(i).padStart(3, "0")}`,
          action: `action.${i}`,
          occurred_at: new Date(Date.UTC(2026, 11, 9, 12, 0, 0) - i * 1000).toISOString(),
        }),
      );
    });

    it("loads the next page with the cursor and the same filters, then ends", async () => {
      const user = userEvent.setup();
      renderAudit("/audit?actor_type=owner_session");
      await screen.findByText("action.0", { selector: "code" });
      expect(screen.getAllByRole("row")).toHaveLength(51);
      expect(screen.queryByText("action.55", { selector: "code" })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Load more" }));

      expect(await screen.findByText("action.55", { selector: "code" })).toBeInTheDocument();
      expect(screen.getAllByRole("row")).toHaveLength(61);
      expect(requestedPaths(fetchMock)).toContain(
        "GET /v1/audit?actor_type=owner_session&cursor=c50",
      );
      expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
      expect(screen.getByText("End of the audit log.")).toBeInTheDocument();
    });
  });

  describe("revoke", () => {
    it("revokes a personal access token only after confirmation", async () => {
      const confirm = vi
        .spyOn(window, "confirm")
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(true);
      const user = userEvent.setup();
      renderAudit();
      await screen.findByText("token.create");

      const button = within(rowFor("token.create")).getByRole("button", {
        name: "Revoke token (token.create)",
      });
      await user.click(button);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(requestedPaths(fetchMock)).not.toContain(`DELETE /v1/tokens/${TOKEN_ID}`);

      await user.click(button);

      await waitFor(() => {
        expect(requestedPaths(fetchMock)).toContain(`DELETE /v1/tokens/${TOKEN_ID}`);
      });
      expect(await within(rowFor("token.create")).findByText("Revoked.")).toBeInTheDocument();
      // The list reloads after the action so the new audit row can show up.
      expect(requestedPaths(fetchMock).filter((p) => p === "GET /v1/audit").length).toBeGreaterThan(
        1,
      );
    });

    it("revokes a share using the stream id on the entry", async () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const user = userEvent.setup();
      renderAudit();
      await screen.findByText("share.accept");

      await user.click(
        within(rowFor("share.accept")).getByRole("button", { name: "Revoke share (share.accept)" }),
      );

      await waitFor(() => {
        expect(requestedPaths(fetchMock)).toContain(
          `DELETE /v1/streams/${STREAM_ID}/shares/${SHARE_ID}`,
        );
      });
      expect(await within(rowFor("share.accept")).findByText("Revoked.")).toBeInTheDocument();
    });

    it("handles a 404 as already revoked, without an error banner", async () => {
      state.revokeGone.add(TOKEN_ID);
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const user = userEvent.setup();
      renderAudit();
      await screen.findByText("token.create");

      await user.click(
        within(rowFor("token.create")).getByRole("button", { name: "Revoke token (token.create)" }),
      );

      expect(
        await within(rowFor("token.create")).findByText("Already revoked or no longer exists."),
      ).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("offers revoke only for tokens and shares", async () => {
      renderAudit();
      await screen.findByText("token.create");

      expect(screen.getAllByRole("button", { name: /^Revoke/ })).toHaveLength(2);
      expect(within(rowFor("device.pair")).queryByRole("button")).not.toBeInTheDocument();
      expect(within(rowFor("stream.messages.read")).queryByRole("button")).not.toBeInTheDocument();
    });
  });

  describe("export", () => {
    let createObjectURL: ReturnType<typeof vi.fn>;
    let revokeObjectURL: ReturnType<typeof vi.fn>;
    let downloads: string[];

    beforeEach(() => {
      createObjectURL = vi.fn(() => "blob:audit");
      revokeObjectURL = vi.fn();
      Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
      Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true });
      downloads = [];
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        downloads.push(this.download);
      });
    });

    it("downloads the CSV with the current filters", async () => {
      const user = userEvent.setup();
      renderAudit("/audit?actor_type=pat");
      await screen.findByText("stream.messages.read");

      await user.click(screen.getByRole("button", { name: "Export CSV" }));

      expect(await screen.findByText("Export downloaded.")).toBeInTheDocument();
      expect(requestedPaths(fetchMock)).toContain("GET /v1/audit/export?actor_type=pat&format=csv");
      expect(downloads).toEqual(["audit-log.csv"]);
      const blob = createObjectURL.mock.calls[0]?.[0] as Blob;
      expect(await blob.text()).toContain("stream.messages.read");
      expect(await blob.text()).not.toContain("token.create");
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:audit");
      expect(screen.queryByText(/capped/)).not.toBeInTheDocument();
    });

    it("downloads JSON as newline-delimited objects", async () => {
      const user = userEvent.setup();
      renderAudit();
      await screen.findByText("token.create");

      await user.click(screen.getByRole("button", { name: "Export JSON (NDJSON)" }));

      await screen.findByText("Export downloaded.");
      expect(requestedPaths(fetchMock)).toContain("GET /v1/audit/export?format=json");
      expect(downloads).toEqual(["audit-log.ndjson"]);
      const text = await (createObjectURL.mock.calls[0]?.[0] as Blob).text();
      expect(text.split("\n")).toHaveLength(5);
      expect(JSON.parse(text.split("\n")[0] as string).action).toBe("token.create");
    });

    it("tells the user when the export was capped", async () => {
      state.auditExportTruncated = true;
      const user = userEvent.setup();
      renderAudit();
      await screen.findByText("token.create");

      await user.click(screen.getByRole("button", { name: "Export CSV" }));

      expect(await screen.findByText(/capped at 50,000 rows/)).toBeInTheDocument();
      expect(downloads).toEqual(["audit-log.csv"]);
      expect(screen.queryByText("Export downloaded.")).not.toBeInTheDocument();
    });

    it("shows an export failure inline and downloads nothing", async () => {
      const user = userEvent.setup();
      renderAudit("/audit?actor_type=bogus");
      await screen.findByText(/must be one of/);

      await user.click(screen.getByRole("button", { name: "Export CSV" }));

      expect(await screen.findAllByRole("alert")).not.toHaveLength(0);
      await waitFor(() => {
        expect(
          screen.getByText(/Invalid query parameters \(check the filters\)/),
        ).toBeInTheDocument();
      });
      expect(downloads).toEqual([]);
    });
  });

  it("shows an inline error with a retry when the list cannot load", async () => {
    state.auditFailure = 500;
    const user = userEvent.setup();
    renderAudit();

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the audit log");
    expect(screen.getByLabelText("Action")).toBeInTheDocument();

    state.auditFailure = null;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("token.create")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
