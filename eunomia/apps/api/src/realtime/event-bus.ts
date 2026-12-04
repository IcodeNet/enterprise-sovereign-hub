export type RealtimeEventType =
  | "connected"
  | "ping"
  | "turn_received"
  | "assistant_reply"
  | "approval_requested"
  | "guardrail_blocked"
  | "challenge_requested"
  | "consent_requested"
  | "consent_recorded"
  | "approval_decided"
  | "turn_failed"
  | "handed_to_person"
  /** A write's card was shown; nothing sent yet. */
  | "write_offered"
  /** A confirmed write was sent to the platform, with its outcome. */
  | "write_sent";

export interface RealtimeEvent {
  type: RealtimeEventType;
  customerId: string;
  timestamp: string;
  traceId?: string;
  message: string;
}

const REDACTED_ASSISTANT_REPLY_MESSAGE = "assistant reply generated (content redacted)";

type Subscriber = (event: RealtimeEvent) => void;

class EventBus {
  private readonly subscribers = new Map<string, Set<Subscriber>>();

  public subscribe(customerId: string, fn: Subscriber): () => void {
    const bucket = this.subscribers.get(customerId) ?? new Set<Subscriber>();
    bucket.add(fn);
    this.subscribers.set(customerId, bucket);

    return () => {
      const existing = this.subscribers.get(customerId);
      existing?.delete(fn);
      if (existing === undefined || existing.size === 0) {
        this.subscribers.delete(customerId);
      }
    };
  }

  public publish(event: RealtimeEvent): void {
    const bucket = this.subscribers.get(event.customerId);
    if (bucket === undefined || bucket.size === 0) return;
    const safeEvent = sanitizeRealtimeEvent(event);
    for (const fn of bucket) {
      fn(safeEvent);
    }
  }
}

function sanitizeRealtimeEvent(event: RealtimeEvent): RealtimeEvent {
  return event.type === "assistant_reply"
    ? {
        ...event,
        message: REDACTED_ASSISTANT_REPLY_MESSAGE,
      }
    : event;
}

export const realtimeEventBus = new EventBus();
