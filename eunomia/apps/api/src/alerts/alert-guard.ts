/**
 * Langfuse alerts that Eunomia acts on (owner decision 2026-11-04, option b:
 * alerts tell the owner, and Eunomia protects customers by itself).
 *
 * Langfuse evaluates an alert (e.g. "share of grounded replies below 95% over
 * the last hour") and sends a signed webhook on every severity change. Each
 * alert is configured here with an action:
 * - "offline_only": while it is at ALERT, no live model is used; every turn
 *   is answered offline, from the tools' own figures, and says why.
 * - "notify": the owner is told; nothing else changes.
 * Every alert, whatever its action, is logged for the owner (an Azure Monitor
 * rule on `alert: true` lines sends the email, as for the spend ceiling).
 *
 * Langfuse sends the payload below (docs, read 2026-11-04): type
 * "monitor-alert", payload.monitorId, payload.severity (UNKNOWN, OK, WARNING,
 * ALERT, NO_DATA, PAUSED) and a human-readable payload.message. Recovery
 * (back to OK) is always sent, which is what lifts an offline-only alert.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type AlertAction = "offline_only" | "notify";
export type AlertSeverity = "UNKNOWN" | "OK" | "WARNING" | "ALERT" | "NO_DATA" | "PAUSED";

export interface LangfuseAlertEvent {
  id: string;
  type: string;
  payload: {
    monitorId: string;
    severity: AlertSeverity;
    message?: { title?: string; body?: string };
    permalink?: string;
  };
}

export interface AlertLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/**
 * Langfuse's signature: header "t=<timestamp>,v1=<hex>", where <hex> is the
 * HMAC-SHA256 of "<timestamp>.<raw body>" with the webhook's secret. Compared
 * in constant time; a malformed header or a digest of the wrong length is a
 * failure, never an exception.
 */
export function verifyLangfuseSignature(rawBody: string, header: string, secret: string): boolean {
  const [tsPair, sigPair] = header.split(",", 2);
  const timestamp = tsPair?.startsWith("t=") ? tsPair.slice(2) : null;
  const received = sigPair?.startsWith("v1=") ? sigPair.slice(3) : null;
  if (!timestamp || !received || !/^[0-9a-f]+$/i.test(received)) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest();
  const given = Buffer.from(received, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface FiringAlert {
  monitorId: string;
  title: string;
  since: string;
}

export interface AlertGuard {
  /** The offline-only alert currently firing, if any: while set, no live model is used. */
  onlineBlockedBy(): FiringAlert | null;
  /** Applies one webhook event; returns false for a repeat of an event already applied. */
  receive(event: LangfuseAlertEvent): boolean;
}

/** Nothing configured: no alert ever blocks (tests and set-ups without Langfuse alerts). */
export const noAlerts: AlertGuard = {
  onlineBlockedBy: () => null,
  receive: () => true,
};

const REMEMBERED_EVENT_IDS = 500;

export class LangfuseAlertGuard implements AlertGuard {
  private readonly firing = new Map<string, FiringAlert>();
  /** Event ids already applied, so a retried delivery is not applied twice. */
  private readonly seen: string[] = [];

  public constructor(
    private readonly options: {
      actions: Record<string, AlertAction>;
      log: AlertLog;
      now?: () => Date;
    },
  ) {}

  public onlineBlockedBy(): FiringAlert | null {
    return this.firing.values().next().value ?? null;
  }

  public receive(event: LangfuseAlertEvent): boolean {
    if (this.seen.includes(event.id)) return false;
    this.seen.push(event.id);
    if (this.seen.length > REMEMBERED_EVENT_IDS) this.seen.shift();

    const { monitorId, severity } = event.payload;
    const action = this.options.actions[monitorId] ?? "notify";
    const title = event.payload.message?.title ?? monitorId;
    const details = {
      alert: true,
      errorClass: "langfuse_alert",
      monitorId,
      severity,
      action,
      title,
      body: event.payload.message?.body,
      permalink: event.payload.permalink,
    };

    /**
     * Only ALERT starts offline-only. OK, WARNING (improving from ALERT) and
     * PAUSED (the owner switched the alert off) lift it. NO_DATA and UNKNOWN
     * leave it as it is: no data is not proof the problem has gone, and
     * answering offline is always safe.
     */
    if (action === "offline_only" && severity === "ALERT") {
      if (!this.firing.has(monitorId)) {
        const since = (this.options.now?.() ?? new Date()).toISOString();
        this.firing.set(monitorId, { monitorId, title, since });
      }
      this.options.log.error(
        details,
        "alert firing: live models paused, every turn answered offline",
      );
    } else if (severity === "OK" || severity === "WARNING" || severity === "PAUSED") {
      const lifted = this.firing.delete(monitorId);
      const log = severity === "WARNING" ? this.options.log.warn : this.options.log.info;
      log.call(
        this.options.log,
        { ...details, lifted },
        lifted ? "alert eased: live models back on" : "alert update",
      );
    } else if (severity === "ALERT") {
      this.options.log.error(details, "alert firing (notify only)");
    } else {
      this.options.log.warn(details, "alert update");
    }
    return true;
  }
}

/** EUNOMIA_ALERT_ACTIONS_JSON: monitor id -> "offline_only" or "notify"; a bad value stops start-up. */
export function alertActionsFromEnv(raw: string | undefined): Record<string, AlertAction> {
  if (raw === undefined || raw.trim() === "") return {};
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const actions: Record<string, AlertAction> = {};
  for (const [monitorId, action] of Object.entries(parsed)) {
    if (action !== "offline_only" && action !== "notify") {
      throw new Error(
        `EUNOMIA_ALERT_ACTIONS_JSON: "${monitorId}" must be "offline_only" or "notify"`,
      );
    }
    actions[monitorId] = action;
  }
  return actions;
}
