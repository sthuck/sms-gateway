import { StreamError } from "../../domain/stream/errors.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";
import type { StreamRepository } from "../../ports/outbound/stream-repository.js";
import type { ListedStream, OwnedListedStream, SharedListedStream } from "./list-streams.js";

export type GetStreamDeps = {
  streams: StreamRepository;
  shares: ShareRepository;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class GetStream {
  constructor(private readonly deps: GetStreamDeps) {}

  async execute(input: { ownerId: string; streamId: string }): Promise<ListedStream> {
    if (!UUID_RE.test(input.streamId)) {
      throw new StreamError("invalid_request", 400, "Invalid stream id");
    }
    try {
      const owned = await this.deps.streams.findById(input.ownerId, input.streamId);
      if (owned) {
        const result: OwnedListedStream = { ...owned, shared: false };
        return result;
      }

      const shared = await this.deps.shares.listSharedStreams(input.ownerId);
      const entry = shared.find((s) => s.streamId === input.streamId);
      if (!entry) {
        throw new StreamError("not_found", 404, "Stream not found");
      }
      const result: SharedListedStream = {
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
      return result;
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      if (err instanceof StreamError) throw err;
      throw InfrastructureError.wrap(err, "stream get failed");
    }
  }
}
