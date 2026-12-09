import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Stream } from "../api/types";
import { renderStreams } from "../test/render-streams";
import { makeMessagePage, makeStream, type MockApi } from "../test/streams-fixtures";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ api }) }));

const stream = makeStream();
const streamPath = `/v1/streams/${stream.id}`;

function mockStream(
  current: () => Stream,
  pages: Record<string, ReturnType<typeof makeMessagePage>>,
) {
  api.get.mockImplementation(async (path: string) => {
    if (path === streamPath) return current();
    if (path.startsWith(`${streamPath}/messages`)) {
      const cursor = new URL(path, "http://x").searchParams.get("cursor") ?? "";
      const page = pages[cursor];
      if (!page) throw new Error(`unexpected cursor ${cursor}`);
      return page;
    }
    if (path.startsWith("/v1/streams?")) return { streams: [], limit: 200 };
    throw new Error(`unexpected GET ${path}`);
  });
}

function pollCalls() {
  return api.get.mock.calls.filter(([path]) => path === streamPath);
}

describe("StreamDetailPage", () => {
  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows the definition and paginates member messages with Load more", async () => {
    mockStream(() => stream, {
      "": makeMessagePage(["m1", "m2"], "cursor-2"),
      "cursor-2": makeMessagePage(["m3"], null),
    });
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`);

    expect(await screen.findByRole("heading", { name: "Bank alerts" })).toBeInTheDocument();
    expect(screen.getByText('Sender starts with "BANK"')).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(await screen.findByText("Message m1")).toBeInTheDocument();
    expect(screen.queryByText("Message m3")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Message m3")).toBeInTheDocument();
    expect(screen.getByText("Message m1")).toBeInTheDocument();
    expect(screen.getByText("Message m2")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith(expect.stringContaining("cursor=cursor-2"));
  });

  it("shows a load-more failure inline without replacing the page", async () => {
    mockStream(() => stream, { "": makeMessagePage(["m1"], "cursor-2") });
    api.get.mockImplementation(async (path: string) => {
      if (path === streamPath) return stream;
      if (path.includes("cursor=cursor-2")) throw new ApiError(500, "Server exploded");
      return makeMessagePage(["m1"], "cursor-2");
    });
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`);

    await user.click(await screen.findByRole("button", { name: "Load more" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Server exploded");
    expect(screen.getByText("Message m1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load more" })).toBeEnabled();
  });

  it("deletes only after confirmation and returns to the list", async () => {
    mockStream(() => stream, { "": makeMessagePage([], null) });
    api.delete.mockResolvedValue(undefined);
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`);

    await user.click(await screen.findByRole("button", { name: "Delete" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.delete).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("No streams yet.")).toBeInTheDocument();
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(streamPath);
  });

  it("shows a delete failure and stays on the page", async () => {
    mockStream(() => stream, { "": makeMessagePage([], null) });
    api.delete.mockRejectedValue(new ApiError(404, "Stream not found"));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`);

    await user.click(await screen.findByRole("button", { name: "Delete" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Stream not found");
    expect(screen.getByRole("heading", { name: "Bank alerts" })).toBeInTheDocument();
  });

  it("polls the stream while backfill is pending/running and stops when it completes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let status: Stream["backfill_status"] = "pending";
    mockStream(() => ({ ...stream, backfill_status: status }), {
      "": makeMessagePage([], null),
    });
    renderStreams(api as MockApi, `/streams/${stream.id}`);

    expect(await screen.findByText("Pending")).toBeInTheDocument();
    expect(screen.getByText(/Re-evaluating existing messages/)).toBeInTheDocument();
    const initialCalls = pollCalls().length;

    status = "running";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText("Running")).toBeInTheDocument();
    expect(pollCalls().length).toBeGreaterThan(initialCalls);

    status = "completed";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText("Completed")).toBeInTheDocument();
    expect(screen.queryByText(/Re-evaluating existing messages/)).not.toBeInTheDocument();

    const settled = pollCalls().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(pollCalls()).toHaveLength(settled);
  });

  it("does not poll a completed stream", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockStream(() => stream, { "": makeMessagePage([], null) });
    renderStreams(api as MockApi, `/streams/${stream.id}`);
    await screen.findByText("Completed");
    const calls = pollCalls().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(pollCalls()).toHaveLength(calls);
  });

  it("shows not found for an unknown stream without clearing anything", async () => {
    api.get.mockRejectedValue(new ApiError(404, "not found"));
    renderStreams(api as MockApi, `/streams/${stream.id}`);
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Stream not found.");
    });
    expect(screen.getByRole("link", { name: "Back to streams" })).toBeInTheDocument();
  });

  it("keeps the page through a network error while polling and recovers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let mode: "ok" | "offline" = "ok";
    let status: Stream["backfill_status"] = "pending";
    mockStream(
      () => {
        if (mode === "offline") throw new TypeError("Failed to fetch");
        return { ...stream, backfill_status: status };
      },
      { "": makeMessagePage([], null) },
    );
    renderStreams(api as MockApi, `/streams/${stream.id}`);
    await screen.findByText("Pending");

    mode = "offline";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText(/Could not refresh the backfill status/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Bank alerts" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    mode = "ok";
    status = "completed";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText("Completed")).toBeInTheDocument();
    expect(screen.queryByText(/Could not refresh/)).not.toBeInTheDocument();
  });

  it("stops polling when the stream no longer exists", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let gone = false;
    mockStream(
      () => {
        if (gone) throw new ApiError(404, "Stream not found");
        return { ...stream, backfill_status: "running" };
      },
      { "": makeMessagePage([], null) },
    );
    renderStreams(api as MockApi, `/streams/${stream.id}`);
    await screen.findByText("Running");

    gone = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText(/This stream no longer exists/)).toBeInTheDocument();
    const settled = pollCalls().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(pollCalls()).toHaveLength(settled);
  });

  it("backs off, then stops with a resume option when the backfill never finishes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockStream(() => ({ ...stream, backfill_status: "pending" }), {
      "": makeMessagePage([], null),
    });
    renderStreams(api as MockApi, `/streams/${stream.id}`);
    await screen.findByText("Pending");
    const initial = pollCalls().length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    expect(pollCalls().length - initial).toBe(5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(pollCalls().length - initial).toBe(6);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(pollCalls().length - initial).toBe(6);

    for (let second = 0; second < 600; second += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
    }
    expect(await screen.findByText(/taking longer than expected/)).toBeInTheDocument();
    const stalled = pollCalls().length;
    expect(stalled - initial).toBe(30);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(pollCalls()).toHaveLength(stalled);

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(pollCalls().length).toBeGreaterThan(stalled));
    expect(screen.queryByText(/taking longer than expected/)).not.toBeInTheDocument();
  });

  it("pauses polling while the tab is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockStream(() => ({ ...stream, backfill_status: "running" }), {
      "": makeMessagePage([], null),
    });
    renderStreams(api as MockApi, `/streams/${stream.id}`);
    await screen.findByText("Running");

    let hidden = true;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const paused = pollCalls().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(pollCalls()).toHaveLength(paused);

    hidden = false;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(pollCalls().length).toBeGreaterThan(paused);
  });

  it("keeps pages loaded with Load more when refreshing the first page", async () => {
    const at = (n: number) => new Date(Date.UTC(2026, 11, 2, 10, 0, 0) - n * 1000).toISOString();
    const msg = (id: string, n: number) => ({
      ...makeMessagePage([id], null).messages[0]!,
      received_at: at(n),
    });
    const pages: Record<string, ReturnType<typeof makeMessagePage>> = {
      "": {
        messages: [msg("m1", 0), msg("m2", 1)],
        next_cursor: "c2",
        limit: 50,
        order: "received_at" as const,
      },
      c2: { messages: [msg("m3", 2)], next_cursor: "c3", limit: 50, order: "received_at" as const },
    };
    mockStream(() => stream, pages);
    const user = userEvent.setup();
    renderStreams(api as MockApi, `/streams/${stream.id}`);

    await user.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Message m3")).toBeInTheDocument();

    pages[""] = {
      messages: [msg("m0", -1), msg("m1", 0)],
      next_cursor: "c1b",
      limit: 50,
      order: "received_at" as const,
    };
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    expect(await screen.findByText("Message m0")).toBeInTheDocument();
    expect(screen.getByText("Message m2")).toBeInTheDocument();
    expect(screen.getByText("Message m3")).toBeInTheDocument();
    const order = screen.getAllByText(/^Message m/).map((el) => el.textContent);
    expect(order).toEqual(["Message m0", "Message m1", "Message m2", "Message m3"]);
    expect(screen.getByRole("button", { name: "Load more" })).toBeInTheDocument();
  });
});
