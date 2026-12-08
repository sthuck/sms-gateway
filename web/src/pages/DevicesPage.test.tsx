import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api/client";
import type { DeviceList, OwnerDevice } from "../api/types";

const mockGet = vi.fn();
const mockPatch = vi.fn();
const mockPost = vi.fn();
const mockApi = {
  get: mockGet,
  patch: mockPatch,
  post: mockPost,
  delete: vi.fn(),
} satisfies Pick<ApiClient, "get" | "patch" | "post" | "delete">;

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    api: mockApi,
  }),
}));

import { DevicesPage } from "./DevicesPage";

const device: OwnerDevice = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Pixel",
  status: "active",
  created_at: "2026-01-01T00:00:00.000Z",
  last_seen_at: null,
  revoked_at: null,
};

describe("DevicesPage revoke", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockGet.mockResolvedValue({
      devices: [device],
      next_cursor: null,
      limit: 50,
    } satisfies DeviceList);
  });

  it("loads additional pages when Load more is clicked", async () => {
    const second: OwnerDevice = {
      ...device,
      id: "22222222-2222-4222-8222-222222222222",
      name: "Pixel 2",
    };
    mockGet.mockImplementation(async (path: string) => {
      if (String(path).includes("cursor=")) {
        return {
          devices: [second],
          next_cursor: null,
          limit: 50,
        } satisfies DeviceList;
      }
      return {
        devices: [device],
        next_cursor: "cursor-1",
        limit: 50,
      } satisfies DeviceList;
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <DevicesPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Load more" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() => {
      expect(screen.getByDisplayValue("Pixel 2")).toBeInTheDocument();
    });
    expect(mockGet.mock.calls.some((c) => String(c[0]).includes("cursor=cursor-1"))).toBe(true);
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("calls revoke when the user confirms", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockPost.mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <DevicesPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Revoke" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Revoke" }));

    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(mockPost).toHaveBeenCalledWith(`/v1/devices/${device.id}/revoke`);
    confirmSpy.mockRestore();
  });

  it("skips revoke when the user declines", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <DevicesPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Revoke" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Revoke" }));

    expect(mockPost).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
});
