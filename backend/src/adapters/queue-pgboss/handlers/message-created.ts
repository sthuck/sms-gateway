import type { ClassifyMessage } from "../../../application/use-cases/classify-message.js";
import type { MessageCreatedEvent } from "../events.js";
import type { OwnerJobHandler } from "../register.js";

export type MessageCreatedHandlerDeps = {
  classifyMessage: ClassifyMessage;
};

/**
 * Live stream classification for `message.created` (STH-24).
 * Decrypts the body once, evaluates the owner's streams (rules → AI
 * placeholder), writes memberships idempotently, and notifies only for new
 * rows. Never logs bodies, senders, or emails.
 */
export function createMessageCreatedHandler(
  deps: MessageCreatedHandlerDeps,
): OwnerJobHandler<MessageCreatedEvent> {
  return async ({ event, log }) => {
    const result = await deps.classifyMessage.execute({
      ownerId: event.owner_id,
      messageId: event.message_id,
    });

    if (!result.messageFound) {
      log.info(
        { messageId: event.message_id, deviceId: event.device_id },
        "message.created: message absent; nothing to classify",
      );
      return;
    }

    for (const skip of result.skippedStreams) {
      log.warn(
        { streamId: skip.streamId, reason: skip.reason, messageId: event.message_id },
        "message.created: skipped stream during classification",
      );
    }

    log.info(
      {
        messageId: event.message_id,
        deviceId: event.device_id,
        matched: result.matches.length,
        notified: result.notified,
        skipped: result.skippedStreams.length,
      },
      "message.created: classification complete",
    );
  };
}
