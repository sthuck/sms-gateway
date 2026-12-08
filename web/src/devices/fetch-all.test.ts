import { describe, expect, it, vi } from "vitest";
import type { DeviceList } from "../api/types";
import { fetchAllDevices } from "./fetch-all";

describe("fetchAllDevices", () => {
  it("follows next_cursor until null", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        devices: [{ id: "1" }],
        next_cursor: "c1",
        limit: 50,
      } as unknown as DeviceList)
      .mockResolvedValueOnce({
        devices: [{ id: "2" }],
        next_cursor: null,
        limit: 50,
      } as unknown as DeviceList);

    const devices = await fetchAllDevices({ get });
    expect(devices.map((d) => d.id)).toEqual(["1", "2"]);
    expect(get).toHaveBeenNthCalledWith(1, "/v1/devices?limit=50");
    expect(get).toHaveBeenNthCalledWith(2, "/v1/devices?limit=50&cursor=c1");
  });
});
