import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { AnyStream, StreamShare } from "../api/types";
import { renderStreams } from "../test/render-streams";
import {
  makeMessagePage,
  makePreview,
  makeCreatedShare,
  makeShare,
  makeSharedStream,
  makeStream,
  type MockApi,
} from "../test/streams-fixtures";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ api }) }));

const stream = makeStream();
const sharesPath = `/v1/streams/${stream.id}/shares`;
const ON = { sharingEnabled: true };
const OFF = { sharingEnabled: false };

let shares: StreamShare[] = [];
let currentStream: AnyStream = stream;

function mockBackend() {
  api.get.mockImplementation(async (path: string) => {
    if (path === `/v1/streams/${stream.id}`) return currentStream;
    if (path.startsWith(`/v1/streams/${stream.id}/messages`)) return makeMessagePage([], null);
    if (path === sharesPath) return { shares };
    if (path.startsWith("/v1/devices")) return { devices: [], next_cursor: null, limit: 50 };
    throw new Error(`unexpected GET ${path}`);
  });
}

const shareCalls = () =>
  [...api.get.mock.calls, ...api.post.mock.calls, ...api.delete.mock.calls].filter(([path]) =>
    String(path).includes("/shares"),
  );

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Share" }));
  return screen.findByRole("dialog");
}

describe("stream sharing (flag on)", () => {
  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    shares = [];
    currentStream = stream;
    mockBackend();
    api.post.mockResolvedValue(makePreview());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists each share with email, status and last viewed", async () => {
    shares = [
      makeShare({ id: "s1", invitee_email: "active@example.com", status: "active" }),
      makeShare({
        id: "s2",
        invitee_email: "pending@example.com",
        status: "pending",
        last_read_at: null,
      }),
      makeShare({
        id: "s3",
        invitee_email: "late@example.com",
        status: "expired",
        expires_at: "2020-01-01T00:00:00.000Z",
        last_read_at: null,
      }),
      makeShare({
        id: "s4",
        invitee_email: "no@example.com",
        status: "declined",
        last_read_at: null,
      }),
      makeShare({ id: "s5", invitee_email: "gone@example.com", status: "revoked" }),
    ];
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);

    const table = await screen.findByRole("table", { name: "People this stream is shared with" });
    const rows = within(table).getAllByRole("row").slice(1);
    const status = (index: number) =>
      within(rows[index] as HTMLElement).getByText(/^(Pending|Active|Declined|Revoked|Expired)$/)
        .textContent;
    expect(rows).toHaveLength(5);
    expect(status(0)).toBe("Active");
    expect(status(1)).toBe("Pending");
    expect(status(2)).toBe("Expired");
    expect(status(3)).toBe("Declined");
    expect(status(4)).toBe("Revoked");
    expect(within(rows[0] as HTMLElement).getByText("active@example.com")).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).queryByText("Never")).not.toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText("Never")).toBeInTheDocument();
    expect(
      within(rows[0] as HTMLElement).getByRole("button", { name: "Revoke active@example.com" }),
    ).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).queryByRole("button")).not.toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).queryByRole("button")).not.toBeInTheDocument();
    for (const cell of within(table).getAllByRole("cell")) {
      expect(cell).toHaveAttribute("data-label");
    }
  });

  it("opens an accessible dialog with the visibility and no-email notes and no history or masking choice", async () => {
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);

    const dialog = await openDialog(user);

    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName('Share "Bank alerts"');
    expect(within(dialog).getByLabelText("Email address")).toHaveFocus();
    expect(dialog).toHaveTextContent(/will see this stream's messages, including any/);
    expect(dialog).toHaveTextContent(/codes/);
    expect(dialog).toHaveTextContent(/No email is sent/);
    expect(dialog).toHaveTextContent(/app URL/);
    expect(within(dialog).queryByLabelText(/history|mask/i)).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("radio")).not.toBeInTheDocument();
  });

  it("closes on Escape and returns focus to the Share button", async () => {
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    await openDialog(user);

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share" })).toHaveFocus();
  });

  it("keeps Tab focus inside the dialog", async () => {
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByLabelText("Email address"), "kid@example.com");
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();

    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it("invites by email, shows the same success UI and refreshes the list", async () => {
    api.post.mockImplementation(async (path: string) => {
      if (path === sharesPath) {
        shares = [
          makeShare({
            id: "new-share",
            invitee_email: "kid@example.com",
            status: "pending",
            accepted_at: null,
            last_read_at: null,
          }),
        ];
        return makeCreatedShare({ invitee_email: "kid@example.com" });
      }
      return makePreview();
    });
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByLabelText("Email address"), "  kid@example.com ");
    await user.click(within(dialog).getByRole("button", { name: "Send invite" }));

    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      "Invite created for kid@example.com.",
    );
    expect(dialog).toHaveTextContent("No email was sent");
    expect(api.post).toHaveBeenCalledWith(sharesPath, { email: "kid@example.com" });

    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const table = await screen.findByRole("table");
    expect(within(table).getByText("kid@example.com")).toBeInTheDocument();
    expect(within(table).getByText("Pending")).toBeInTheDocument();
  });

  it("never reveals whether the invitee has an account: identical success UI either way", async () => {
    const pending = (email: string) => makeCreatedShare({ invitee_email: email });
    api.post.mockImplementation(async (path: string, body: { email: string }) =>
      path === sharesPath ? pending(body.email) : makePreview(),
    );
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);

    const successFor = async (email: string) => {
      await user.type(within(dialog).getByLabelText("Email address"), email);
      await user.click(within(dialog).getByRole("button", { name: "Send invite" }));
      await within(dialog).findByText(`Invite created for ${email}.`);
      const text = dialog.textContent?.replaceAll(email, "<EMAIL>");
      await user.click(within(dialog).getByRole("button", { name: "Invite another person" }));
      return text;
    };

    const existingAccount = await successFor("existing.user@example.com");
    const unknownPerson = await successFor("nobody.yet@example.org");

    expect(existingAccount).toBe(unknownPerson);
    expect(existingAccount).not.toMatch(/account|exist|regist|sign.?up|already|found/i);
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it("shows a 403 inline in the dialog and keeps the typed email", async () => {
    api.post.mockImplementation(async (path: string) => {
      if (path === sharesPath) {
        throw new ApiError(403, "Personal access tokens are read-only", {
          code: "forbidden",
          title: "Forbidden",
          status: 403,
        });
      }
      return makePreview();
    });
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByLabelText("Email address"), "kid@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Send invite" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Personal access tokens are read-only",
    );
    expect(within(dialog).getByLabelText("Email address")).toHaveValue("kid@example.com");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("renders field errors next to the email input and other problems and network errors inline", async () => {
    api.post
      .mockRejectedValueOnce(
        new ApiError(400, "Invalid request", {
          code: "invalid_request",
          errors: [{ path: "email", message: "cannot invite yourself" }],
        }),
      )
      .mockRejectedValueOnce(
        new ApiError(429, "Invite rate limit exceeded", { code: "invite_rate_limited" }),
      )
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);
    const input = within(dialog).getByLabelText("Email address");
    const send = () => user.click(within(dialog).getByRole("button", { name: "Send invite" }));

    await user.type(input, "me@example.com");
    await send();
    expect(await within(dialog).findByText("cannot invite yourself")).toBeInTheDocument();
    expect(input).toHaveAccessibleDescription("cannot invite yourself");
    expect(input).toHaveAttribute("aria-invalid", "true");

    await send();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Invite rate limit exceeded",
    );

    await send();
    await waitFor(() => {
      expect(within(dialog).getByRole("alert")).toHaveTextContent("Could not reach the server");
    });
  });

  it("revokes only after confirmation and refreshes the list", async () => {
    shares = [makeShare({ id: "s1", invitee_email: "kid@example.com", status: "active" })];
    api.delete.mockImplementation(async () => {
      shares = [
        { ...(shares[0] as StreamShare), status: "revoked", ended_at: "2026-12-09T09:00:00.000Z" },
      ];
    });
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);

    const revoke = await screen.findByRole("button", { name: "Revoke kid@example.com" });
    await user.click(revoke);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toContain("kid@example.com");
    expect(api.delete).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Revoke kid@example.com" }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledExactlyOnceWith(`${sharesPath}/s1`));
    expect(await screen.findByText("Revoked")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Revoke kid@example.com" }),
    ).not.toBeInTheDocument();
  });

  it("shows a revoke failure inline in the row", async () => {
    shares = [makeShare({ id: "s1", invitee_email: "kid@example.com" })];
    api.delete.mockRejectedValue(
      new ApiError(403, "Forbidden for this credential", { code: "forbidden" }),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);

    await user.click(await screen.findByRole("button", { name: "Revoke kid@example.com" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Forbidden for this credential");
    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  it("keeps the stream page usable when the share list cannot be loaded", async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path === sharesPath) throw new ApiError(404, "Not found", { code: "not_found" });
      if (path === `/v1/streams/${stream.id}`) return stream;
      return makeMessagePage([], null);
    });
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load shares: Not found");
    expect(screen.getByRole("heading", { name: "Bank alerts" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share" })).toBeInTheDocument();
  });

  it("does not offer sharing on a stream shared with the caller", async () => {
    currentStream = makeSharedStream({ name: "Bank alerts" });
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);

    await screen.findByRole("heading", { name: "Bank alerts" });
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    expect(shareCalls()).toHaveLength(0);
  });

  it("does not call the owner-only share endpoint when editing a stream shared with the caller", async () => {
    currentStream = makeSharedStream();
    renderStreams(api as MockApi, `/streams/${stream.id}/edit`, ON);

    expect(await screen.findByRole("alert")).toHaveTextContent("Stream not found.");
    expect(shareCalls()).toHaveLength(0);
  });

  it("warns in the rule editor how many people see the stream", async () => {
    shares = [
      makeShare({ id: "a", status: "active" }),
      makeShare({ id: "b", status: "active" }),
      makeShare({ id: "c", status: "pending" }),
      makeShare({ id: "d", status: "revoked" }),
    ];
    renderStreams(api as MockApi, `/streams/${stream.id}/edit`, ON);

    expect(
      await screen.findByText("Changing rules changes what 2 people see."),
    ).toBeInTheDocument();
  });

  it("uses the singular for one person and shows no banner without active shares", async () => {
    shares = [makeShare({ status: "active" })];
    const { unmount, router } = renderStreams(api as MockApi, `/streams/${stream.id}/edit`, ON);
    expect(
      await screen.findByText("Changing rules changes what 1 person sees."),
    ).toBeInTheDocument();
    unmount();
    router.dispose();

    shares = [makeShare({ status: "pending" })];
    renderStreams(api as MockApi, `/streams/${stream.id}/edit`, ON);
    await screen.findByLabelText("Name");
    expect(screen.queryByText(/Changing rules changes what/)).not.toBeInTheDocument();
  });

  it("shows no banner when the share count cannot be loaded", async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path === sharesPath) throw new ApiError(404, "Not found");
      if (path === `/v1/streams/${stream.id}`) return stream;
      if (path.startsWith("/v1/devices")) return { devices: [], next_cursor: null, limit: 50 };
      throw new Error(`unexpected GET ${path}`);
    });
    renderStreams(api as MockApi, `/streams/${stream.id}/edit`, ON);
    await screen.findByLabelText("Name");
    expect(screen.queryByText(/Changing rules changes what/)).not.toBeInTheDocument();
  });

  it("revalidation after an invite does not lose the open dialog's success message", async () => {
    api.post.mockImplementation(async (path: string, body: { email: string }) =>
      path === sharesPath ? makeCreatedShare({ invitee_email: body.email }) : makePreview(),
    );
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByLabelText("Email address"), "kid@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Send invite" }));
    await act(async () => {});

    expect(await within(dialog).findByRole("status")).toHaveTextContent("Invite created");
  });
});

describe("stream sharing review follow-ups (flag on)", () => {
  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    shares = [];
    currentStream = stream;
    mockBackend();
    api.post.mockResolvedValue(makePreview());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("labels the in-flight invite button 'Inviting…', not 'Sending…', since no email is sent", async () => {
    let finish!: () => void;
    api.post.mockImplementation(
      (path: string) =>
        new Promise((resolve) => {
          finish = () => resolve(makeCreatedShare());
          if (path !== sharesPath) resolve(makePreview());
        }),
    );
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByLabelText("Email address"), "kid@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Send invite" }));

    expect(await within(dialog).findByRole("button", { name: "Inviting…" })).toBeDisabled();
    expect(within(dialog).queryByText(/Sending/)).not.toBeInTheDocument();
    await act(async () => finish());
  });

  it("makes the background inert while the dialog is open and restores it on close", async () => {
    const user = userEvent.setup();
    const { container } = renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    await openDialog(user);

    expect(container).toHaveAttribute("inert");

    await user.keyboard("{Escape}");
    expect(container).not.toHaveAttribute("inert");
  });

  it("moves focus to the Done button on the success view instead of dropping it to the page", async () => {
    api.post.mockImplementation(async (path: string) =>
      path === sharesPath ? makeCreatedShare() : makePreview(),
    );
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByLabelText("Email address"), "kid@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Send invite" }));

    const done = await within(dialog).findByRole("button", { name: "Done" });
    expect(done).toHaveFocus();
  });

  it("uses the server's expired status and does not derive expiry from expires_at", async () => {
    shares = [
      makeShare({
        id: "server-expired",
        invitee_email: "expired@example.com",
        status: "expired",
        expires_at: "2020-01-01T00:00:00.000Z",
        last_read_at: null,
      }),
      makeShare({
        id: "stale-looking",
        invitee_email: "pending@example.com",
        status: "pending",
        expires_at: "2020-01-01T00:00:00.000Z",
        last_read_at: null,
      }),
    ];
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);

    const expiredRow = (await screen.findByText("expired@example.com")).closest(
      "tr",
    ) as HTMLElement;
    expect(within(expiredRow).getByText("Expired")).toBeInTheDocument();
    expect(within(expiredRow).queryByRole("button")).not.toBeInTheDocument();
    const pendingRow = screen.getByText("pending@example.com").closest("tr") as HTMLElement;
    expect(within(pendingRow).getByText("Pending")).toBeInTheDocument();
    expect(
      within(pendingRow).getByRole("button", { name: "Cancel invite for pending@example.com" }),
    ).toBeInTheDocument();
  });

  it("lowercases and trims the email before inviting", async () => {
    api.post.mockImplementation(async (path: string, body: { email: string }) =>
      path === sharesPath ? makeCreatedShare({ invitee_email: body.email }) : makePreview(),
    );
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByLabelText("Email address"), "  Kid@Example.COM ");
    await user.click(within(dialog).getByRole("button", { name: "Send invite" }));

    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      "Invite created for kid@example.com.",
    );
    expect(api.post).toHaveBeenCalledWith(sharesPath, { email: "kid@example.com" });
  });

  it("rejects an implausible email inline without calling the API", async () => {
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);
    const dialog = await openDialog(user);
    const input = within(dialog).getByLabelText("Email address");

    await user.type(input, "not-an-email");
    await user.click(within(dialog).getByRole("button", { name: "Send invite" }));

    expect(await within(dialog).findByText("Enter a valid email address.")).toBeInTheDocument();
    expect(input).toHaveAccessibleDescription("Enter a valid email address.");
    expect(api.post.mock.calls.filter(([path]) => path === sharesPath)).toHaveLength(0);
  });

  it("calls the action Cancel invite for pending rows and Revoke for active rows", async () => {
    shares = [
      makeShare({
        id: "p",
        invitee_email: "pending@example.com",
        status: "pending",
        last_read_at: null,
      }),
      makeShare({ id: "a", invitee_email: "active@example.com", status: "active" }),
    ];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`, ON);

    const cancel = await screen.findByRole("button", {
      name: "Cancel invite for pending@example.com",
    });
    expect(cancel).toHaveTextContent("Cancel invite");
    expect(screen.getByRole("button", { name: "Revoke active@example.com" })).toHaveTextContent(
      "Revoke",
    );

    await user.click(cancel);
    expect(confirm.mock.calls[0]?.[0]).toMatch(/Cancel the invite for pending@example.com/);
  });
});

describe("stream sharing (flag off)", () => {
  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    shares = [makeShare()];
    currentStream = stream;
    mockBackend();
  });

  it("renders nothing share-related on the stream page and never calls share endpoints", async () => {
    renderStreams(api as MockApi, `/streams/${stream.id}`, OFF);

    await screen.findByRole("heading", { name: "Bank alerts" });
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Shared with/)).not.toBeInTheDocument();
    expect(screen.queryByRole("table", { name: /shared with/i })).not.toBeInTheDocument();
    expect(shareCalls()).toHaveLength(0);
  });

  it("shows no banner in the rule editor and never calls share endpoints", async () => {
    renderStreams(api as MockApi, `/streams/${stream.id}/edit`, OFF);

    await screen.findByLabelText("Name");
    expect(screen.queryByText(/Changing rules changes what/)).not.toBeInTheDocument();
    expect(shareCalls()).toHaveLength(0);
  });

  it("is off by default in the build config and registers no share routes", async () => {
    const { config } = await import("../config");
    expect(config.streamSharingEnabled).toBe(false);

    const { router } = renderStreams(api as MockApi, `/streams/${stream.id}/shares`, OFF);
    await waitFor(() => expect(router.state.initialized).toBe(true));
    expect(shareCalls()).toHaveLength(0);
  });
});
