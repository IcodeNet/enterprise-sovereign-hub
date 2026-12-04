/**
 * How an installation writes money, dates and times
 * (docs/installation-extraction.md, fix 8): its language (a BCP 47 tag,
 * "en-GB"), its currency (an ISO 4217 code, "GBP") and its time zone (an
 * IANA name, "Europe/London").
 *
 * The core's default is UK English, pounds and UK time; a domain pack may
 * set its own (`locale` in pack.json) and a platform may override any part
 * (`locale` in instance.json). A value Intl does not know is not used: that
 * part stays as the layer below set it, and the installation panel lists the
 * error, so a typo can never show a customer a broken figure.
 *
 * The savings domain's rules are UK rules (FSCS protection, ISAs), so its
 * tools stay in pounds whatever is set here; what follows the locale is the
 * core's own wording: record replies, their scoring, and the web app's times.
 */

export interface InstallationLocale {
  language: string;
  currency: string;
  timeZone: string;
}

export const CORE_LOCALE: InstallationLocale = {
  language: "en-GB",
  currency: "GBP",
  timeZone: "Europe/London",
};

export type LocaleSource = "platform" | "domain" | "core";

const KEYS = ["language", "currency", "timeZone"] as const;

/** Why one value cannot be used; null when it can. */
function problemWith(key: (typeof KEYS)[number], value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return `${key} must be a non-empty string`;
  try {
    if (key === "language") {
      if (Intl.getCanonicalLocales(value)[0] !== value) {
        return `language "${value}" is not a canonical language tag (try "${Intl.getCanonicalLocales(value)[0]}")`;
      }
    } else if (key === "currency") {
      if (!/^[A-Z]{3}$/.test(value) || !Intl.supportedValuesOf("currency").includes(value)) {
        return `currency "${value}" is not an ISO 4217 code this runtime knows`;
      }
    } else {
      // Throws a RangeError for a zone it does not know.
      void new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions();
    }
  } catch {
    return `${key} "${value}" is not known`;
  }
  return null;
}

/**
 * The installation's locale from its layers, lowest first: the core, the
 * domain's, the platform's. Each value says which layer set it; a value that
 * fails its check is skipped and listed in `errors`, with the layer it came from.
 */
export function resolveLocale(layers: {
  domain?: Partial<Record<string, unknown>> | undefined;
  platform?: Partial<Record<string, unknown>> | undefined;
}): {
  locale: InstallationLocale;
  sources: Record<keyof InstallationLocale, LocaleSource>;
  errors: string[];
} {
  const locale = { ...CORE_LOCALE };
  const sources: Record<keyof InstallationLocale, LocaleSource> = {
    language: "core",
    currency: "core",
    timeZone: "core",
  };
  const errors: string[] = [];
  for (const layer of ["domain", "platform"] as const) {
    const values = layers[layer];
    if (!values) continue;
    for (const key of KEYS) {
      if (!(key in values)) continue;
      const problem = problemWith(key, values[key]);
      if (problem) {
        errors.push(`${layer}: ${problem}`);
        continue;
      }
      locale[key] = values[key] as string;
      sources[key] = layer;
    }
  }
  return { locale, sources, errors };
}

/** How many minor units make one major unit: 100 for GBP, 1 for JPY. */
function minorDigits(currency: string): number {
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits as number;
}

/** A sum held in minor units, in the locale's language and its currency's own decimals ("£842.50"). */
export function formatMoney(
  minorUnits: number,
  locale: InstallationLocale = CORE_LOCALE,
  currency: string = locale.currency,
): string {
  const digits = minorDigits(currency);
  return new Intl.NumberFormat(locale.language, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
  }).format(minorUnits / 10 ** digits);
}

/** A calendar date ("2026-12-01"), written out in the locale's language ("1 December 2026"). */
export function formatDay(isoDate: string, locale: InstallationLocale = CORE_LOCALE): string {
  return new Intl.DateTimeFormat(locale.language, {
    day: "numeric",
    month: "long",
    year: "numeric",
    // A calendar date has no time zone: read and written as the same day everywhere.
    timeZone: "UTC",
  }).format(new Date(`${isoDate}T00:00:00Z`));
}
