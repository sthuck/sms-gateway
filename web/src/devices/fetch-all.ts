import type { ApiClient } from "../api/client";
import type { DeviceList, OwnerDevice } from "../api/types";
import { devicesListPath } from "./query";

const PAGE_LIMIT = 50;

/** Follow `next_cursor` until exhausted (newest-first pages). */
export async function fetchAllDevices(api: Pick<ApiClient, "get">): Promise<OwnerDevice[]> {
  const devices: OwnerDevice[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page: DeviceList = await api.get<DeviceList>(
      devicesListPath({ limit: PAGE_LIMIT, cursor }),
    );
    devices.push(...page.devices);
    if (!page.next_cursor) {
      return devices;
    }
    cursor = page.next_cursor;
  }
}
