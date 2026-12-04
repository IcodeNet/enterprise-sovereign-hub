/**
 * A fictional council's system, for local development and tests only
 * (docs/platform-tools.md, Writes): it sends a resident's recent
 * collections, each with the last day it takes a report of one as missed,
 * and takes the report. Its rule for that day follows Brookfield's own FAQ
 * ("by the end of the next working day"); a real council sends its own. It
 * keeps what it did, as a platform must: the same idempotency key always
 * gets the same answer, and a collection already reported is refused. All
 * fictional.
 */
import type { WriteHandler } from "./records-server.js";

/** One collection as the council's `listRecentCollections` sends it. */
export interface Collection {
  collectionId: string;
  bins: string;
  collectionDate: string;
  reportableUntil: string;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const addDays = (isoDate: string, days: number) => {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const weekday = (isoDate: string) => new Date(`${isoDate}T00:00:00Z`).getUTCDay();

/** The next working day after a date (bank holidays are left out: fictional rounds). */
export function nextWorkingDay(isoDate: string): string {
  let day = addDays(isoDate, 1);
  while (weekday(day) === 0 || weekday(day) === 6) day = addDays(day, 1);
  return day;
}

/**
 * Each resident's last two collection days on or before today, from their
 * round's weekday: food waste every week, and recycling and general waste
 * in turn, by the week's number.
 */
export function roundsFrom(
  collectionDays: Record<string, string>,
  today: string,
): Record<string, Collection[]> {
  return Object.fromEntries(
    Object.entries(collectionDays).map(([customerId, dayName]) => {
      const target = WEEKDAYS.indexOf(dayName);
      let last = today;
      while (weekday(last) !== target) last = addDays(last, -1);
      const collections = [last, addDays(last, -7)].flatMap((date) => {
        const week = Math.floor(Date.parse(`${date}T00:00:00Z`) / (7 * 86_400_000));
        const until = nextWorkingDay(date);
        return [week % 2 === 0 ? "recycling" : "general waste", "food waste"].map((bins) => ({
          collectionId: `col-${date.replaceAll("-", "")}-${bins.replace(" ", "-")}`,
          bins,
          collectionDate: date,
          reportableUntil: until,
        }));
      });
      return [customerId, collections];
    }),
  );
}

/**
 * The council's two endpoints: the resident's collections (a read, answered
 * fresh each time, so a dev server left running keeps today's), and the
 * missed-bin report, refused outside the council's own window.
 */
export function councilHandlers(
  paths: { collections: string; report: string },
  options: {
    today?: () => string;
    /** The residents' collections; default: from each round's weekday (roundsFrom). */
    collections?: (today: string) => Record<string, Collection[]>;
    collectionDays?: Record<string, string>;
  } = {},
): {
  collections: WriteHandler;
  report: WriteHandler & { reported: Map<string, unknown>; requests: number };
} {
  const today = () => options.today?.() ?? new Date().toISOString().slice(0, 10);
  const listFor = (customerId: string) =>
    (options.collections ?? ((day) => roundsFrom(options.collectionDays ?? {}, day)))(today())[
      customerId
    ] ?? [];
  const byKey = new Map<string, unknown>();
  const reported = new Map<string, unknown>();
  const report = {
    tool: "reportMissedBin",
    path: paths.report,
    reported,
    requests: 0,
    answer(customerId: string, body: Record<string, unknown>) {
      report.requests += 1;
      const key = typeof body.idempotency_key === "string" ? body.idempotency_key : "";
      if (!key) return { status: "refused", reason: "The request had no idempotency key." };
      const seen = byKey.get(key);
      if (seen) return seen;
      const collection = listFor(customerId).find((c) => c.collectionId === body.collection_id);
      const day = today();
      let answer: unknown;
      if (!collection) {
        answer = { status: "refused", reason: "This isn't one of your collections." };
      } else if (day < collection.collectionDate || day > collection.reportableUntil) {
        answer = {
          status: "refused",
          reason: "This collection can no longer be reported as missed.",
        };
      } else if (reported.has(`${customerId}:${collection.collectionId}`)) {
        answer = { status: "refused", reason: "This missed collection has already been reported." };
      } else {
        answer = {
          status: "done",
          reference: `MB-${key.replaceAll("-", "").slice(0, 8).toUpperCase()}`,
        };
        reported.set(`${customerId}:${collection.collectionId}`, answer);
      }
      byKey.set(key, answer);
      return answer;
    },
  };
  return {
    collections: {
      tool: "listRecentCollections",
      path: paths.collections,
      answer: (customerId) => ({ collections: listFor(customerId) }),
    },
    report,
  };
}
