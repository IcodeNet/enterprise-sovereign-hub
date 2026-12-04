import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { formatGbp, formatIsoDate } from "../agent/eunomia-agent.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { DOMAINS_DIR, installationLocale } from "./domain-pack.js";
import { CORE_LOCALE, formatDay, formatMoney, resolveLocale } from "./locale.js";

test("the core's UK default writes exactly as the savings formatters always have", () => {
  for (const minor of [0, 84_250, 12_500_000, -1_999]) {
    assert.equal(formatMoney(minor), formatGbp(minor));
  }
  assert.equal(formatDay("2026-12-01"), formatIsoDate("2026-12-01"));
  assert.equal(formatMoney(84_250), "£842.50");
});

test("another installation's currency keeps its own decimals and its language's way of writing", () => {
  const ireland = { language: "en-IE", currency: "EUR", timeZone: "Europe/Dublin" };
  assert.equal(formatMoney(84_250, ireland), "€842.50");
  // No minor unit: 842 yen is 842, never 8.42.
  assert.equal(formatMoney(842, { ...CORE_LOCALE, currency: "JPY" }), "JP¥842");
  assert.equal(formatDay("2026-12-01", { ...CORE_LOCALE, language: "de-DE" }), "1. Dezember 2026");
});

test("layers: the platform over the domain over the core; a value Intl does not know is never used", () => {
  const resolved = resolveLocale({
    domain: { language: "en-IE", currency: "EUR", _note: "ignored" },
    platform: { timeZone: "Europe/Dublin", currency: "EURO" },
  });
  assert.deepEqual(resolved.locale, {
    language: "en-IE",
    currency: "EUR",
    timeZone: "Europe/Dublin",
  });
  assert.deepEqual(resolved.sources, {
    language: "domain",
    currency: "domain",
    timeZone: "platform",
  });
  assert.deepEqual(resolved.errors, [
    'platform: currency "EURO" is not an ISO 4217 code this runtime knows',
  ]);
  const broken = resolveLocale({
    platform: { language: "en-gb", timeZone: "Mars/Olympus", currency: "" },
  });
  assert.deepEqual(broken.locale, CORE_LOCALE);
  assert.deepEqual(broken.errors, [
    'platform: language "en-gb" is not a canonical language tag (try "en-GB")',
    "platform: currency must be a non-empty string",
    'platform: timeZone "Mars/Olympus" is not known',
  ]);
  assert.match(
    resolveLocale({ platform: { language: "en_GB" } }).errors[0]!,
    /"en_GB" is not known/,
  );
});

test("every installation in the repository is in pounds, UK English and UK time, set by its domain", () => {
  for (const installation of ["eunomia", "tidewell", "brookfield"]) {
    const { locale, sources, errors } = installationLocale({ EUNOMIA_INSTALLATION: installation });
    assert.deepEqual(locale, CORE_LOCALE, installation);
    assert.deepEqual(errors, [], installation);
    assert.equal(sources.currency, "domain", installation);
  }
});

test("a platform's own locale in instance.json wins over its domain's, and a broken one is listed", async () => {
  await withTempDir("locale-", async (dir) => {
    await mkdir(join(dir, "harbour"), { recursive: true });
    await writeFile(
      join(dir, "harbour", "instance.json"),
      JSON.stringify({
        domain: "councils",
        locale: { language: "en-IE", currency: "EUR", timeZone: "Europe/Dubln" },
      }),
    );
    const { locale, sources, errors } = installationLocale(
      { EUNOMIA_INSTALLATION: "harbour" },
      dir,
      DOMAINS_DIR,
    );
    assert.deepEqual(locale, { language: "en-IE", currency: "EUR", timeZone: "Europe/London" });
    assert.deepEqual(sources, { language: "platform", currency: "platform", timeZone: "domain" });
    assert.deepEqual(errors, ['platform: timeZone "Europe/Dubln" is not known']);
  });
});
