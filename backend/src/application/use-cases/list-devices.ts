import {
  decodeDeviceCursor,
  encodeDeviceCursor,
  type DeviceCursor,
} from "../../domain/device/cursor.js";
import { DeviceError } from "../../domain/device/errors.js";
import type { DeviceListItem } from "../../domain/device/types.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type {
  DeviceAuthRepository,
  DeviceListInput,
} from "../../ports/outbound/device-auth-repository.js";

export const DEFAULT_DEVICE_LIST_LIMIT = 50;
export const MAX_DEVICE_LIST_LIMIT = 200;

export type ListDevicesDeps = {
  devices: DeviceAuthRepository;
};

export type ListDevicesInput = {
  ownerId: string;
  limit?: number;
  cursor?: string;
};

export type ListDevicesResult = {
  devices: DeviceListItem[];
  nextCursor: string | null;
  limit: number;
};

export class ListDevices {
  constructor(private readonly deps: ListDevicesDeps) {}

  async execute(input: ListDevicesInput): Promise<ListDevicesResult> {
    const limit = input.limit ?? DEFAULT_DEVICE_LIST_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_DEVICE_LIST_LIMIT) {
      throw new DeviceError(
        "invalid_request",
        400,
        `limit must be an integer between 1 and ${MAX_DEVICE_LIST_LIMIT}`,
        {
          errors: [
            {
              path: "limit",
              message: `must be an integer between 1 and ${MAX_DEVICE_LIST_LIMIT}`,
            },
          ],
        },
      );
    }

    let cursor: DeviceCursor | undefined;
    if (input.cursor !== undefined) {
      const parsed = decodeDeviceCursor(input.cursor);
      if (!parsed.ok) {
        throw new DeviceError("invalid_request", 400, `cursor ${parsed.message}`, {
          errors: [{ path: "cursor", message: parsed.message }],
        });
      }
      cursor = parsed.value;
    }

    try {
      const listInput: DeviceListInput =
        cursor === undefined
          ? { ownerId: input.ownerId, limit: limit + 1 }
          : { ownerId: input.ownerId, limit: limit + 1, cursor };

      const rows = await this.deps.devices.list(listInput);
      const page = rows.length > limit ? rows.slice(0, limit) : rows;
      const hasMore = rows.length > limit;
      let nextCursor: string | null = null;
      if (hasMore && page.length > 0) {
        const last = page[page.length - 1]!;
        nextCursor = encodeDeviceCursor({ createdAt: last.createdAt, id: last.id });
      }

      return { devices: page, nextCursor, limit };
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      if (err instanceof DeviceError) throw err;
      throw InfrastructureError.wrap(err, "device list failed");
    }
  }
}
