import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRoutes } from "../app-routes";
import { installFakeApi, makeFakeState, requestedPaths, type FakeApiState } from "../test/fake-api";
import {
  makeIncomingShare,
  makeMessagePage,
  makeSharedMessagePage,
  makeSharedStream,
  makeStream,
} from "../test/streams-fixtures";

const ON = { sharingEnabled: true };
const OFF = { sharingEnabled: false };

function renderApp(path: string, options = ON) {
  const router = createMemoryRouter(createAppRoutes(options), { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

const navLink = () => screen.findByRole("link", { name: /^Shared with me/ });

describe("Shared with me", () => {
  let state: FakeApiState;
  let fetchMock: ReturnType<typeof installFakeApi>;

  beforeEach(() => {
    state = makeFakeState({
      incoming: [
        makeIncomingShare({ id: "inv1", stream_id: "s1", stream_name: "Parent's bank" }),
        makeIncomingShare({
          id: "inv2",
          stream_id: "s2",
          stream_name: "School alerts",
          owner: { display_name: null, email: "teacher@example.com" },
        }),
        makeIncomingShare({
          id: "act1",
          stream_id: "s3",
          stream_name: "Family OTPs",
          status: "active",
          accepted_at: "2026-12-05T08:00:00.000Z",
        }),
        makeIncomingShare({
          id: "old1",
          stream_id: "s4",
          stream_name: "Old invite",
          expires_at: "2020-01-01T00:00:00.000Z",
        }),
      ],
    });
    fetchMock = installFakeApi(state);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows a nav badge that matches the pending invites that can still be accepted", async () => {
    renderApp("/");

    const link = await screen.findByRole("link", {
      name: "Shared with me (2 pending invites)",
    });
    expect(link).toHaveAttribute("href", "/shared");
    expect(link).toHaveTextContent("2");
  });

  it("shows no badge when there are no pending invites", async () => {
    state.incoming = [makeIncomingShare({ id: "a", status: "active" })];
    renderApp("/");

    const link = await navLink();
    expect(link).toHaveAccessibleName("Shared with me");
    expect(within(link).queryByText("1")).not.toBeInTheDocument();
  });

  it("lists pending invites with owner, accepted shares and expired invites separately", async () => {
    renderApp("/shared");

    const pending = await screen.findByRole("region", { name: "Pending invites" });
    const items = within(pending).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Parent's bank");
    expect(items[0]).toHaveTextContent("From Alex Parent");
    expect(items[1]).toHaveTextContent("From teacher@example.com");
    expect(
      within(items[0] as HTMLElement).getByRole("button", {
        name: "Accept Parent's bank from Alex Parent",
      }),
    ).toBeInTheDocument();

    const accepted = screen.getByRole("region", { name: "Shared with you" });
    expect(within(accepted).getByText("Family OTPs")).toBeInTheDocument();
    expect(within(accepted).getByRole("link", { name: "Open Family OTPs" })).toHaveAttribute(
      "href",
      "/streams/s3",
    );
    expect(within(accepted).getByRole("button", { name: "Leave Family OTPs" })).toBeInTheDocument();

    const expired = screen.getByRole("region", { name: "Expired invites" });
    expect(within(expired).getByText("Old invite")).toBeInTheDocument();
    expect(within(expired).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("2 pending invites, 1 shared stream");
  });

  it("accepts an invite without a reload: it moves to shared streams and the badge drops", async () => {
    const user = userEvent.setup();
    renderApp("/shared");

    await user.click(
      await screen.findByRole("button", { name: "Accept Parent's bank from Alex Parent" }),
    );

    const accepted = screen.getByRole("region", { name: "Shared with you" });
    await within(accepted).findByText("Parent's bank");
    expect(requestedPaths(fetchMock)).toContain("POST /v1/shares/inv1/accept");
    expect(
      within(screen.getByRole("region", { name: "Pending invites" })).queryByText("Parent's bank"),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("link", { name: "Shared with me (1 pending invite)" }),
    ).toBeInTheDocument();
  });

  it("declines an invite without a reload and updates the badge", async () => {
    const user = userEvent.setup();
    renderApp("/shared");

    await user.click(
      await screen.findByRole("button", { name: "Decline Parent's bank from Alex Parent" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("Parent's bank")).not.toBeInTheDocument();
    });
    expect(requestedPaths(fetchMock)).toContain("POST /v1/shares/inv1/decline");
    expect(
      await screen.findByRole("link", { name: "Shared with me (1 pending invite)" }),
    ).toBeInTheDocument();
    expect(screen.getByText("School alerts")).toBeInTheDocument();
  });

  it("leaves an accepted share only after confirmation", async () => {
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const user = userEvent.setup();
    renderApp("/shared");

    await user.click(await screen.findByRole("button", { name: "Leave Family OTPs" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(requestedPaths(fetchMock)).not.toContain("DELETE /v1/shares/act1");

    await user.click(screen.getByRole("button", { name: "Leave Family OTPs" }));

    await waitFor(() => expect(screen.queryByText("Family OTPs")).not.toBeInTheDocument());
    expect(requestedPaths(fetchMock)).toContain("DELETE /v1/shares/act1");
    expect(screen.getByText("No streams have been shared with you yet.")).toBeInTheDocument();
  });

  it("shows a friendly inline message when an invite is no longer available", async () => {
    state.gone.add("inv1");
    const user = userEvent.setup();
    renderApp("/shared");

    await user.click(
      await screen.findByRole("button", { name: "Accept Parent's bank from Alex Parent" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("no longer available");
    expect(screen.getByText("Parent's bank")).toBeInTheDocument();
  });

  it("moves an invite to expired while the page is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    state.incoming = [
      makeIncomingShare({
        id: "soon",
        stream_name: "Almost expired",
        expires_at: new Date(Date.now() + 10_000).toISOString(),
      }),
    ];
    renderApp("/shared");
    const pending = await screen.findByRole("region", { name: "Pending invites" });
    expect(within(pending).getByText("Almost expired")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });

    expect(await screen.findByRole("region", { name: "Expired invites" })).toHaveTextContent(
      "Almost expired",
    );
    expect(
      within(screen.getByRole("region", { name: "Pending invites" })).queryByText("Almost expired"),
    ).not.toBeInTheDocument();
  });

  it("shows an inline error, keeps the nav and hides the badge when the list cannot load", async () => {
    state.incomingFailure = 500;
    renderApp("/shared");

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load shared streams");
    const link = await navLink();
    expect(link).toHaveAccessibleName("Shared with me");
  });

  describe("flag off", () => {
    it("renders no nav item and never calls a share endpoint", async () => {
      renderApp("/", OFF);

      await screen.findByRole("heading", { name: "Home" });
      expect(screen.queryByRole("link", { name: /Shared with me/ })).not.toBeInTheDocument();
      expect(requestedPaths(fetchMock).filter((p) => p.includes("/shares"))).toEqual([]);
    });

    it("sends /shared back home without calling the grantee endpoints", async () => {
      const router = renderApp("/shared", OFF);

      await screen.findByRole("heading", { name: "Home" });
      expect(router.state.location.pathname).toBe("/");
      expect(requestedPaths(fetchMock).filter((p) => p.includes("/shares"))).toEqual([]);
    });
  });
});

describe("shared streams in the streams list and the read-only view", () => {
  let state: FakeApiState;
  let fetchMock: ReturnType<typeof installFakeApi>;
  const shared = makeSharedStream({ id: "sh1", name: "Parent's bank" });
  const own = makeStream({ id: "own1", name: "My alerts" });

  beforeEach(() => {
    state = makeFakeState({
      streams: { sh1: shared, own1: own },
      pages: {
        "": makeSharedMessagePage(["m1", "m2"], "c2"),
        c2: makeSharedMessagePage(["m3"], null),
      },
    });
    fetchMock = installFakeApi(state);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists shared streams in the normal list labelled with the owner", async () => {
    renderApp("/streams");

    const table = await screen.findByRole("table");
    const sharedRow = within(table).getByRole("link", { name: "Parent's bank" }).closest("tr");
    expect(sharedRow).toHaveTextContent("Shared by Alex Parent");
    expect(within(sharedRow as HTMLElement).queryByText("rules")).not.toBeInTheDocument();
    const ownRow = within(table).getByRole("link", { name: "My alerts" }).closest("tr");
    expect(ownRow).not.toHaveTextContent("Shared by");
    expect(ownRow).toHaveTextContent("Completed");
  });

  it("hides shared streams from the list while sharing is off", async () => {
    renderApp("/streams", OFF);

    await screen.findByRole("link", { name: "My alerts" });
    expect(screen.queryByText("Parent's bank")).not.toBeInTheDocument();
    expect(screen.queryByText(/Shared by/)).not.toBeInTheDocument();
  });

  it("opens a read-only view with the owner banner and no rules, edit, delete or sharing", async () => {
    renderApp("/streams/sh1");

    expect(await screen.findByRole("heading", { name: "Parent's bank" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("Shared by Alex Parent — read-only");
    expect(await screen.findByText("Message m1")).toBeInTheDocument();

    const main = within(screen.getByRole("main"));
    for (const name of [/^Edit$/, /^Delete$/, /^Share$/]) {
      expect(main.queryByRole("button", { name })).not.toBeInTheDocument();
      expect(main.queryByRole("link", { name })).not.toBeInTheDocument();
    }
    expect(
      main.queryByText(/Conditions|Backfill|Version|Mode|Sender starts with/),
    ).not.toBeInTheDocument();
    expect(main.queryByText(/matched by|SIM|device/i)).not.toBeInTheDocument();
    expect(requestedPaths(fetchMock).filter((p) => p.includes("/streams/sh1/shares"))).toEqual([]);
  });

  it("never renders match info even if a server sent owned-stream fields", async () => {
    state.pages[""] = makeMessagePage(["m1"], null);
    renderApp("/streams/sh1");

    await screen.findByText("Message m1");
    expect(screen.queryByText(/matched by/)).not.toBeInTheDocument();
  });

  it("loads more messages when the end of the list scrolls into view", async () => {
    const observers: { callback: IntersectionObserverCallback; disconnected: boolean }[] = [];
    class FakeObserver {
      entry: { callback: IntersectionObserverCallback; disconnected: boolean };
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, disconnected: false };
        observers.push(this.entry);
      }
      observe() {}
      disconnect() {
        this.entry.disconnected = true;
      }
    }
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    renderApp("/streams/sh1");
    await screen.findByText("Message m1");
    expect(screen.queryByText("Message m3")).not.toBeInTheDocument();

    await act(async () => {
      const live = observers.filter((o) => !o.disconnected).at(-1);
      live?.callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    expect(await screen.findByText("Message m3")).toBeInTheDocument();
    expect(
      requestedPaths(fetchMock).some((p) => p.includes("/messages?") && p.includes("cursor=c2")),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("keeps a Load more button as a fallback", async () => {
    const user = userEvent.setup();
    renderApp("/streams/sh1");
    await user.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Message m3")).toBeInTheDocument();
  });

  it("shows a neutral not-found state, not an error page, when the share was revoked", async () => {
    state.revokedStreams.add("sh1");
    renderApp("/streams/sh1");

    expect(await screen.findByRole("heading", { name: "Stream not found" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("no longer shared with you");
    expect(screen.queryByRole("heading", { name: "No longer shared" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Something went wrong/)).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "Shared with me" }),
    ).toHaveAttribute("href", "/shared");
  });

  it("shows a plain Stream not found on owned routes even with sharing on", async () => {
    renderApp("/streams/nope/edit");

    expect(await screen.findByRole("alert")).toHaveTextContent("Stream not found.");
    expect(within(screen.getByRole("main")).queryByText(/shared/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "No longer shared" })).not.toBeInTheDocument();
  });

  it("shows the no-longer-shared state in place when the share is revoked while scrolling", async () => {
    const user = userEvent.setup();
    renderApp("/streams/sh1");
    await screen.findByText("Message m1");

    delete state.pages["c2"];
    await user.click(screen.getByRole("button", { name: "Load more" }));

    expect(await screen.findByRole("heading", { name: "No longer shared" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not retry in a loop after a failed load, only through the Load more button", async () => {
    const observers: { callback: IntersectionObserverCallback; disconnected: boolean }[] = [];
    class FakeObserver {
      entry: { callback: IntersectionObserverCallback; disconnected: boolean };
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, disconnected: false };
        observers.push(this.entry);
      }
      observe() {}
      disconnect() {
        this.entry.disconnected = true;
      }
    }
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    state.pageFailure = 500;
    const user = userEvent.setup();
    renderApp("/streams/sh1");
    await screen.findByText("Message m1");
    const pageLoads = () =>
      requestedPaths(fetchMock).filter((p) => p.includes("/messages?") && p.includes("cursor=c2"));

    await act(async () => {
      const live = observers.filter((o) => !o.disconnected).at(-1);
      live?.callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(pageLoads()).toHaveLength(1);
    // The sentinel stays in view, but no observer is attached anymore, so nothing can retry.
    expect(observers.filter((o) => !o.disconnected)).toHaveLength(0);
    const created = observers.length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(pageLoads()).toHaveLength(1);
    expect(observers).toHaveLength(created);

    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(pageLoads()).toHaveLength(2));

    state.pageFailure = null;
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Message m3")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("treats a shared stream as not found while sharing is off", async () => {
    renderApp("/streams/sh1", OFF);

    expect(await screen.findByRole("alert")).toHaveTextContent("Stream not found.");
    expect(screen.queryByRole("heading", { name: "No longer shared" })).not.toBeInTheDocument();
  });
});
