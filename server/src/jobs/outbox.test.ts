import { describe, expect, it, vi } from "vitest";
import {
  dispatchOutboxOnce,
  outboxRetryDelayMs,
  type OutboxDeliveryStore,
  type PendingOutboxEvent,
} from "./outbox.js";

class MemoryOutbox implements OutboxDeliveryStore {
  event: PendingOutboxEvent | null = {
    eventKey: "event-1",
    projectId: "project-1",
    type: "review.requested",
    resourceType: "deliverable",
    resourceId: "deliverable-1",
    recipientIds: ["user-1", "user-2"],
    title: "Review requested",
    message: "Please review version 1",
    attempts: 0,
  };
  notificationKeys = new Set<string>();
  delivered = false;
  retries: Array<{ delayMs: number; error: string }> = [];
  private claimed = false;

  async reclaimStaleClaims() {}

  async claimNext() {
    if (!this.event || this.claimed || this.delivered) return null;
    this.claimed = true;
    this.event.attempts += 1;
    return { ...this.event };
  }

  async ensureNotifications(event: PendingOutboxEvent) {
    for (const recipientId of event.recipientIds) {
      this.notificationKeys.add(`${event.eventKey}:${recipientId}`);
    }
  }

  async markDelivered() {
    this.delivered = true;
    this.claimed = false;
  }

  async scheduleRetry(_eventKey: string, attempts: number, delayMs: number, error: string) {
    this.retries.push({ delayMs, error });
    if (this.event) this.event.attempts = attempts;
    this.claimed = false;
  }
}

describe("transactional outbox delivery", () => {
  it("retries realtime failures without duplicating durable recipient notifications", async () => {
    const store = new MemoryOutbox();
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let publishAttempts = 0;
    const publish = () => {
      publishAttempts += 1;
      if (publishAttempts === 1) throw new Error("temporary stream failure");
    };

    await expect(dispatchOutboxOnce(store, publish)).resolves.toBe(true);
    expect(store.delivered).toBe(false);
    expect(store.notificationKeys).toEqual(new Set(["event-1:user-1", "event-1:user-2"]));
    expect(store.retries).toEqual([{ delayMs: 2_000, error: "temporary stream failure" }]);

    await expect(dispatchOutboxOnce(store, publish)).resolves.toBe(true);
    expect(store.delivered).toBe(true);
    expect(store.notificationKeys.size).toBe(2);
    expect(publishAttempts).toBe(2);

    logError.mockRestore();
  });

  it("caps exponential delivery backoff", () => {
    expect(outboxRetryDelayMs(0)).toBe(1_000);
    expect(outboxRetryDelayMs(3)).toBe(8_000);
    expect(outboxRetryDelayMs(10)).toBe(60_000);
  });
});
