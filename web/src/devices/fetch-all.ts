import type { ApiClient } from "../api/client";
import type { DeviceList, OwnerDevice } from "../api/types";
import { devicesListPath } from "./query";

const PAGE_LIMIT = 50;
const MAX_PAGES = 50;

/** Follow `next_cursor` until exhausted (newest-first pages). */
export async function fetchAllDevices(api: Pick<ApiClient, "get">): Promise<OwnerDevice[]> {
  const devices: OwnerDevice[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const list: DeviceList = await api.get<DeviceList>(
      devicesListPath({ limit: PAGE_LIMIT, cursor }),
    );
    devices.push(...list.devices);
    if (!list.next_cursor) {
      return devices;
    }
    if (seenCursors.has(list.next_cursor) || list.next_cursor === cursor) {
      throw new Error("Device list pagination cursor repeated");
    }
    seenCursors.add(list.next_cursor);
    cursor = list.next_cursor;
  }
  throw new Error(`Device list exceeded ${MAX_PAGES} pages`);
}
