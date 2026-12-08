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

  it("throws when next_cursor repeats", async () => {
    const get = vi.fn().mockResolvedValue({
      devices: [{ id: "1" }],
      next_cursor: "same",
      limit: 50,
    } as unknown as DeviceList);

    await expect(fetchAllDevices({ get })).rejects.toThrow(/cursor repeated/i);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("throws when page cap is exceeded", async () => {
    let n = 0;
    const get = vi.fn().mockImplementation(async () => {
      n += 1;
      return {
        devices: [{ id: String(n) }],
        next_cursor: `c${n}`,
        limit: 50,
      } as unknown as DeviceList;
    });

    await expect(fetchAllDevices({ get })).rejects.toThrow(/exceeded 50 pages/i);
    expect(get).toHaveBeenCalledTimes(50);
  });
});
