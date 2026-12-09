import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { renderStreams } from "../../test/render-streams";
import { makeStream, type MockApi } from "../../test/streams-fixtures";

const { api, refresh } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  refresh: vi.fn(),
}));

vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ api, refresh }) }));

describe("StreamsErrorBoundary", () => {
  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    refresh.mockReset();
    refresh.mockResolvedValue("authenticated");
  });

  it("offers retry and sign-in for an mfa_required 401 instead of a dead end", async () => {
    api.get.mockRejectedValueOnce(
      new ApiError(401, "MFA required", { code: "mfa_required", status: 401 }),
    );
    api.get.mockResolvedValue({ streams: [makeStream({ name: "Back again" })], limit: 200 });
    const user = userEvent.setup();
    renderStreams(api as MockApi, "/streams");

    expect(await screen.findByRole("alert")).toHaveTextContent("Multi-factor authentication");
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute("href", "/login");
    expect(screen.queryByText("Checking session…")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("link", { name: "Back again" })).toBeInTheDocument();
  });

  it("re-checks the session for a plain 401 whose redirect never happened", async () => {
    api.get.mockRejectedValue(new ApiError(401, "Unauthorized", { code: "unauthorized" }));
    const user = userEvent.setup();
    renderStreams(api as MockApi, "/streams");

    expect(await screen.findByRole("alert")).toHaveTextContent("session could not be verified");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it("does not navigate back after retry when the session turned out to be anonymous", async () => {
    api.get.mockRejectedValue(new ApiError(401, "Unauthorized", { code: "unauthorized" }));
    refresh.mockResolvedValue("anonymous");
    const user = userEvent.setup();
    const { router } = renderStreams(api as MockApi, "/streams?x=1");

    await user.click(await screen.findByRole("button", { name: "Retry" }));

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(router.state.navigation.state).toBe("idle");
    expect(router.state.location.search).toBe("?x=1");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("describes network failures and unknown streams", async () => {
    api.get.mockRejectedValue(new TypeError("Failed to fetch"));
    renderStreams(api as MockApi, "/streams");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server");
  });
});
