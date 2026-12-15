import { Types } from "mongoose";
import { OutboxEvent, Notification } from "../models/schemas.js";
import { publishToUsers } from "../realtime/eventStream.js";

const POLL_INTERVAL_MS = 1_000;
let workerTimer: NodeJS.Timeout | undefined;
let isProcessing = false;

export interface PendingOutboxEvent {
  eventKey: string;
  projectId: string;
  type: string;
  resourceType: string;
  resourceId: string;
  recipientIds: string[];
  title: string;
  message: string;
  attempts: number;
}

export interface OutboxDeliveryStore {
  reclaimStaleClaims(): Promise<void>;
  claimNext(): Promise<PendingOutboxEvent | null>;
  ensureNotifications(event: PendingOutboxEvent): Promise<void>;
  markDelivered(eventKey: string): Promise<void>;
  scheduleRetry(eventKey: string, attempts: number, delayMs: number, error: string): Promise<void>;
}

export function outboxRetryDelayMs(attempts: number): number {
  return Math.min(60_000, 1_000 * 2 ** Math.min(Math.max(0, attempts), 6));
}

export async function dispatchOutboxOnce(
  store: OutboxDeliveryStore,
  publish: (event: PendingOutboxEvent) => void,
): Promise<boolean> {
  await store.reclaimStaleClaims();
  const event = await store.claimNext();
  if (!event) return false;

  try {
    await store.ensureNotifications(event);
    publish(event);
    await store.markDelivered(event.eventKey);
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : "Unknown delivery failure";
    await store.scheduleRetry(event.eventKey, event.attempts, outboxRetryDelayMs(event.attempts), message);
    console.error("Outbox event delivery failed", { eventKey: event.eventKey, attempts: event.attempts });
  }
  return true;
}

const mongoOutboxStore: OutboxDeliveryStore = {
  async reclaimStaleClaims() {
    await OutboxEvent.updateMany(
      { status: "processing", claimedAt: { $lt: new Date(Date.now() - 60_000) } },
      { $set: { status: "pending", claimedAt: null, availableAt: new Date() } },
    );
  },
  async claimNext() {
    const event = await OutboxEvent.findOneAndUpdate(
      { status: "pending", availableAt: { $lte: new Date() } },
      { $set: { status: "processing", claimedAt: new Date() }, $inc: { attempts: 1 } },
      { sort: { availableAt: 1, createdAt: 1 }, new: true },
    );
    if (!event) return null;
    return {
      eventKey: event.eventKey,
      projectId: event.projectId.toString(),
      type: event.type,
      resourceType: event.resourceType,
      resourceId: event.resourceId.toString(),
      recipientIds: event.recipientIds.map((id) => id.toString()),
      title: event.title,
      message: event.message,
      attempts: event.attempts,
    };
  },
  async ensureNotifications(event) {
    if (event.recipientIds.length === 0) return;
    const projectId = new Types.ObjectId(event.projectId);
    const resourceId = new Types.ObjectId(event.resourceId);
    await Notification.bulkWrite(
      event.recipientIds.map((recipientId) => ({
        updateOne: {
          filter: { recipientId: new Types.ObjectId(recipientId), eventKey: event.eventKey },
          update: {
            $setOnInsert: {
              recipientId: new Types.ObjectId(recipientId),
              projectId,
              type: event.type,
              resourceType: event.resourceType,
              resourceId,
              eventKey: event.eventKey,
              title: event.title,
              message: event.message,
              readAt: null,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  },
  async markDelivered(eventKey) {
    await OutboxEvent.updateOne(
      { eventKey, status: "processing" },
      { $set: { status: "delivered", claimedAt: null, deliveredAt: new Date(), lastError: null } },
    );
  },
  async scheduleRetry(eventKey, _attempts, delayMs, error) {
    await OutboxEvent.updateOne(
      { eventKey, status: "processing" },
      {
        $set: {
          status: "pending",
          claimedAt: null,
          availableAt: new Date(Date.now() + delayMs),
          lastError: error,
        },
      },
    );
  },
};

function publishRealtimeEvent(event: PendingOutboxEvent): void {
  publishToUsers(event.recipientIds, {
    id: event.eventKey,
    type: event.type,
    data: {
      eventKey: event.eventKey,
      projectId: event.projectId,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      title: event.title,
      message: event.message,
    },
  });
}

async function pollOutbox(): Promise<void> {
  if (isProcessing) return;
  isProcessing = true;
  try {
    while (await dispatchOutboxOnce(mongoOutboxStore, publishRealtimeEvent)) {
      // Drain currently available work before waiting for the next poll.
    }
  } catch (error) {
    console.error("Outbox polling failed", error);
  } finally {
    isProcessing = false;
  }
}

export function startOutboxWorker(): void {
  if (workerTimer) return;
  void pollOutbox();
  workerTimer = setInterval(() => void pollOutbox(), POLL_INTERVAL_MS);
}

export function stopOutboxWorker(): void {
  if (workerTimer) clearInterval(workerTimer);
  workerTimer = undefined;
}
