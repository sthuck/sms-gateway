import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderStreams } from "../test/render-streams";
import { makeStream, type MockApi } from "../test/streams-fixtures";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ api }) }));

describe("StreamsListPage", () => {
  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
  });

  it("lists streams with name, mode and backfill status badge, without counts", async () => {
    api.get.mockResolvedValue({
      streams: [
        makeStream({ id: "a", name: "Bank alerts", backfill_status: "completed" }),
        makeStream({ id: "b", name: "OTP", mode: "hybrid", backfill_status: "running" }),
        makeStream({ id: "c", name: "Pending one", backfill_status: "pending" }),
        makeStream({ id: "d", name: "Broken", backfill_status: "failed" }),
      ],
      limit: 100,
    });
    renderStreams(api as MockApi, "/streams");

    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    expect(
      within(rows[0] as HTMLElement).getByRole("link", { name: "Bank alerts" }),
    ).toHaveAttribute("href", "/streams/a");
    expect(within(rows[1] as HTMLElement).getByText("hybrid")).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText("Completed")).toHaveAttribute(
      "data-status",
      "completed",
    );
    expect(within(rows[1] as HTMLElement).getByText("Running")).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText("Pending")).toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).getByText("Failed")).toBeInTheDocument();
    expect(within(table).queryByRole("columnheader", { name: /count|messages/i })).toBeNull();
    expect(api.get).toHaveBeenCalledWith("/v1/streams?limit=100");
  });

  it("shows an empty state and links to the builder", async () => {
    api.get.mockResolvedValue({ streams: [], limit: 100 });
    const user = userEvent.setup();
    renderStreams(api as MockApi, "/streams");

    expect(await screen.findByText("No streams yet.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New stream" })).toHaveAttribute(
      "href",
      "/streams/new",
    );
    await user.click(screen.getByRole("link", { name: "New stream" }));
    expect(await screen.findByRole("heading", { name: "New stream" })).toBeInTheDocument();
  });
});
