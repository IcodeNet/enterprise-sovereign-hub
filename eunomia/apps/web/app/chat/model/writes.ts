/**
 * A write's card (docs/platform-tools.md, Writes): what it shows after the
 * customer presses Confirm. The API's answer decides it; a reply that never
 * came is never read as done, and the card says pressing again is safe,
 * because the request carries the same key and can only be made once.
 */
import { apiUrl, authHeaders } from "./api";

/** The card the API sends with a turn that offers a write. */
export type WriteRequest = {
  writeId: string;
  write: string;
  title: string;
  offer: string;
  /** The heading over the choices ("Account", "Collection"). */
  legend: string;
  options: Array<{
    accountId: string;
    account: string;
    line: string;
    /**
     * Set when the bank lets the customer choose part of the whole, in pence:
     * its smallest and largest part, and the whole. Null: the whole only.
     */
    part: { minMinorUnits: number; maxMinorUnits: number; wholeMinorUnits: number } | null;
  }>;
  confirmLabel: string;
  /** Set when the platform cannot undo the write once made. */
  warning: string | null;
  expiresAt: string;
};

export type WriteStatus = "offered" | "sending" | "done" | "refused" | "unconfirmed" | "expired";

/** What the card shows once a press was answered (or was not). */
export type WriteOutcome = {
  status: WriteStatus | "not_sent";
  message: string;
  /** Whether a press (again) may help: unconfirmed, or a press that never reached the API. */
  canConfirm: boolean;
};

const UNKNOWN =
  "We could not reach the server, so we don't know whether this was sent. Pressing again is safe: it can only be done once.";
const STILL_SENDING = "Still waiting for the answer. Pressing again sends nothing more.";
const EXPIRED = "This card has expired. Ask again to see your accounts as they are now.";
const MAINTENANCE = "We're closed for maintenance, so nothing was sent. Please try again later.";
const REFUSED_HERE = "This request can't be confirmed here.";

const POUNDS = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 2,
});
/** Pence as the card writes them: "£1,500.00". */
export const formatPence = (minorUnits: number) => POUNDS.format(minorUnits / 100);

/** "1500", "1,500.50" or "£1500": pounds with at most two decimals. */
const POUNDS_TYPED = /^£?\s*(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/;

/**
 * The part a customer typed, in pence, checked against the bank's limits the
 * card was sent with. The API checks it again; this only says what is wrong
 * before anything is pressed.
 */
export function partFromInput(
  typed: string,
  part: { minMinorUnits: number; maxMinorUnits: number },
): { ok: true; amountMinorUnits: number } | { ok: false; error: string } {
  const text = typed.trim();
  const limits = `Choose from ${formatPence(part.minMinorUnits)} to ${formatPence(part.maxMinorUnits)}.`;
  if (!POUNDS_TYPED.test(text)) return { ok: false, error: `Type an amount in pounds. ${limits}` };
  const [whole = "0", pence = ""] = text.replace(/[£,\s]/g, "").split(".");
  const amountMinorUnits = Number(whole) * 100 + Number(pence.padEnd(2, "0"));
  if (amountMinorUnits < part.minMinorUnits || amountMinorUnits > part.maxMinorUnits) {
    return { ok: false, error: limits };
  }
  return { ok: true, amountMinorUnits };
}

/** The card's state from the confirm call's HTTP status and body; status 0: no answer at all. */
export function writeOutcome(httpStatus: number, body: unknown): WriteOutcome {
  const view = (body ?? {}) as {
    status?: WriteStatus;
    message?: string | null;
    canConfirm?: boolean;
  };
  if (httpStatus === 200 && view.status) {
    if (view.status === "sending") {
      return { status: "sending", message: STILL_SENDING, canConfirm: false };
    }
    return {
      status: view.status,
      message: view.message ?? "",
      canConfirm: view.canConfirm === true,
    };
  }
  if (httpStatus === 410) return { status: "expired", message: EXPIRED, canConfirm: false };
  if (httpStatus === 503) return { status: "not_sent", message: MAINTENANCE, canConfirm: true };
  if (httpStatus === 409) {
    const sent = (body as { write?: { message?: string | null } } | null)?.write?.message;
    return { status: "unconfirmed", message: sent ?? REFUSED_HERE, canConfirm: false };
  }
  const limits = (body as { part?: { minMinorUnits: number; maxMinorUnits: number } | null } | null)
    ?.part;
  if (httpStatus === 400 && limits) {
    // An amount the bank does not allow: nothing was sent, and another amount may be chosen.
    return {
      status: "not_sent",
      message: `Nothing was sent: that amount is outside what the bank allows. Choose from ${formatPence(limits.minMinorUnits)} to ${formatPence(limits.maxMinorUnits)}.`,
      canConfirm: true,
    };
  }
  if (httpStatus >= 400 && httpStatus < 500) {
    return { status: "not_sent", message: REFUSED_HERE, canConfirm: false };
  }
  return { status: "unconfirmed", message: UNKNOWN, canConfirm: true };
}

/**
 * Presses Confirm: one call to the API, which sends the request to the
 * platform, for the account chosen and, when the customer chose one, the part.
 */
export async function confirmWrite(
  token: string,
  writeId: string,
  accountId: string,
  amountMinorUnits?: number,
): Promise<WriteOutcome> {
  try {
    const response = await fetch(apiUrl(`/v1/writes/${encodeURIComponent(writeId)}/confirm`), {
      method: "POST",
      headers: authHeaders(token, { "content-type": "application/json" }),
      body: JSON.stringify({
        accountId,
        ...(amountMinorUnits !== undefined ? { amountMinorUnits } : {}),
      }),
    });
    const body: unknown = await response.json().catch(() => null);
    return writeOutcome(response.status, body);
  } catch {
    return writeOutcome(0, null);
  }
}
