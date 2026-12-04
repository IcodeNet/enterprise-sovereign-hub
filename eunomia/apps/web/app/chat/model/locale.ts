/**
 * How this screen writes times (docs/installation-extraction.md, fix 8):
 * the installation's language and time zone as GET /v1/installation serves
 * them, already checked by the API. The core's default is UK English and UK
 * time, the same as the API's.
 */
export type ScreenLocale = { language: string; currency: string; timeZone: string };

export const UK_LOCALE: ScreenLocale = {
  language: "en-GB",
  currency: "GBP",
  timeZone: "Europe/London",
};

/** "UK time" for London; otherwise the zone's own name in the locale's language ("Central European Time"). */
export function timeZoneLabel(locale: ScreenLocale): string {
  if (locale.timeZone === "Europe/London") return "UK time";
  const name = new Intl.DateTimeFormat(locale.language, {
    timeZone: locale.timeZone,
    timeZoneName: "longGeneric",
  })
    .formatToParts(new Date(0))
    .find((part) => part.type === "timeZoneName")?.value;
  return name ?? locale.timeZone;
}
