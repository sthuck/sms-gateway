import type { SharedStreamListEntry } from "../../domain/share/types.js";
import type { Stream } from "../../domain/stream/types.js";
import { StreamError } from "../../domain/stream/errors.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";
import type { StreamRepository } from "../../ports/outbound/stream-repository.js";

export type ListStreamsDeps = {
  streams: StreamRepository;
  shares: ShareRepository;
};

export const DEFAULT_STREAM_LIST_LIMIT = 50;
/** Raised to 200 so MCP `list_streams` can omit cursor pagination (STH-93). */
export const MAX_STREAM_LIST_LIMIT = 200;

/** Owned stream in the merged list (includes rules / AI prompt). */
export type OwnedListedStream = Stream & { shared: false };

/** Shared stream in the merged list (rules / AI prompt omitted). */
export type SharedListedStream = {
  shared: true;
  id: string;
  name: string;
  mode: SharedStreamListEntry["mode"];
  version: number;
  backfillStatus: SharedStreamListEntry["backfillStatus"];
  createdAt: Date;
  updatedAt: Date;
  owner: {
    displayName: string | null;
    email: string;
  };
};

export type ListedStream = OwnedListedStream | SharedListedStream;

function toSharedListed(entry: SharedStreamListEntry): SharedListedStream {
  return {
    shared: true,
    id: entry.streamId,
    name: entry.streamName,
    mode: entry.mode,
    version: entry.version,
    backfillStatus: entry.backfillStatus,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    owner: {
      displayName: entry.ownerDisplayName,
      email: entry.ownerEmail,
    },
  };
}

export class ListStreams {
  constructor(private readonly deps: ListStreamsDeps) {}

  async execute(input: { ownerId: string; limit?: number }): Promise<ListedStream[]> {
    const limit = input.limit ?? DEFAULT_STREAM_LIST_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_STREAM_LIST_LIMIT) {
      throw new StreamError(
        "invalid_request",
        400,
        `limit must be an integer between 1 and ${MAX_STREAM_LIST_LIMIT}`,
      );
    }
    try {
      const [owned, shared] = await Promise.all([
        this.deps.streams.list(input.ownerId, limit),
        this.deps.shares.listSharedStreams(input.ownerId),
      ]);
      const ownedItems: OwnedListedStream[] = owned.map((s) => ({ ...s, shared: false }));
      const sharedItems = shared.map(toSharedListed);
      return [...ownedItems, ...sharedItems];
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      if (err instanceof StreamError) throw err;
      throw InfrastructureError.wrap(err, "stream list failed");
    }
  }
}
