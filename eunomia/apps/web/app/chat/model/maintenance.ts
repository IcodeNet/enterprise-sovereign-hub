/**
 * The maintenance banner (design review section 4; roadmap 18). The API
 * answers a customer turn with 503 "maintenance" and Retry-After while the
 * maintenance switch is on; the page shows a calm banner with the time
 * Eunomia is back, and pauses sending until then.
 */
import { timeZoneLabel, UK_LOCALE, type ScreenLocale } from "./locale";

/** "14:30", or "Thursday 09:00" when it is not today, in the installation's time zone (fix 8). */
const timeFormat = (locale: ScreenLocale, withDay: boolean) =>
  new Intl.DateTimeFormat(locale.language, {
    ...(withDay ? { weekday: "long" as const } : {}),
    hour: "2-digit",
    minute: "2-digit",
    timeZone: locale.timeZone,
  });
const dayIn = (time: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(time);

/** When maintenance ends, from a 503 maintenance reply; null for any other reply. */
export function maintenanceUntil(
  status: number,
  body: { errorClass?: string },
  retryAfter: string | null,
  now: number = Date.now(),
): Date | null {
  if (status !== 503 || body.errorClass !== "maintenance") return null;
  const seconds = Number(retryAfter);
  // No usable Retry-After: assume a short wait, so the page asks again soon.
  return new Date(now + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1_000);
}

/** The banner's words: the time the assistant is back, in the installation's time, with the day if it is not today there. */
export function maintenanceMessage(
  until: Date,
  assistantName: string,
  now: number = Date.now(),
  locale: ScreenLocale = UK_LOCALE,
): string {
  const sameDay = dayIn(now, locale.timeZone) === dayIn(until.getTime(), locale.timeZone);
  const when = timeFormat(locale, !sameDay).format(until);
  return `${assistantName} is down for planned maintenance until ${when} (${timeZoneLabel(locale)}). Your conversation is kept; please come back then.`;
}
