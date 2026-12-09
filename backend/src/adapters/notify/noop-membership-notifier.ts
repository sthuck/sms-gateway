import type {
  MembershipCreatedEvent,
  MembershipNotifier,
} from "../../ports/outbound/membership-notifier.js";

/** Default notifier — no SSE/webhooks yet (STH-24). */
export class NoopMembershipNotifier implements MembershipNotifier {
  async notifyMembershipCreated(_event: MembershipCreatedEvent): Promise<void> {
    // Intentionally empty.
  }
}
