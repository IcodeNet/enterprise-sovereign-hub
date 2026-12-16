import { FileJsonRecordStore } from "../shared/file-json-record-store.js";
import {
  DEFAULT_MODEL_PRICES,
  everyoneInvited,
  FileInviteSource,
  LedgerSpendGuard,
  unguardedSpend,
  type LedgerRecord,
  type ModelPrice,
  type SpendGuard,
  type SpendNotifier,
  type SpendLedger,
} from "./spend-guard.js";

export const DEFAULT_SPEND_LEDGER_PATH = "./data/spend-ledger.json";
/** Owner decision 2026-11-03: start the monthly paid-model ceiling at £3. */
export const DEFAULT_MONTHLY_CEILING_GBP = 3;
/** Owner decision 2026-11-03: a code's default daily allowance is 20 paid-model turns. */
export const DEFAULT_DAILY_PAID_TURNS = 20;

/**
 * Builds the guard from the environment.
 *
 * - EUNOMIA_INVITES_PATH: the invites file (principal id -> label, dailyPaidTurns,
 *   revoked). In production it is required: without it nobody is invited.
 *   In development, without it every code gets the default allowance.
 * - EUNOMIA_MONTHLY_CEILING_GBP (default 3), EUNOMIA_MODEL_PRICES_JSON
 *   (model -> pounds per million input/output tokens), EUNOMIA_SPEND_LEDGER_PATH.
 * - EUNOMIA_SPEND_GUARD=off turns it off; unit tests (NODE_ENV=test) start
 *   with it off because no real provider is ever called there.
 */
export function spendGuardFromEnv(
  env: NodeJS.ProcessEnv,
  ledgerPath: string,
  notifier: SpendNotifier,
  /** Shared counts in Postgres (roadmap 11a), when there is a database. */
  sharedLedger?: SpendLedger,
): SpendGuard {
  const setting = (env.EUNOMIA_SPEND_GUARD ?? "").trim().toLowerCase();
  if (setting === "off" || (setting === "" && env.NODE_ENV === "test")) return unguardedSpend;
  const invitesPath = env.EUNOMIA_INVITES_PATH ?? "";
  const invites =
    invitesPath !== "" || env.NODE_ENV === "production"
      ? new FileInviteSource(invitesPath)
      : everyoneInvited(DEFAULT_DAILY_PAID_TURNS);
  return new LedgerSpendGuard({
    invites,
    ledger: sharedLedger ?? new FileJsonRecordStore<LedgerRecord>(ledgerPath),
    monthlyCeilingGbp: monthlyCeilingFromEnv(env),
    prices: pricesFromEnv(env.EUNOMIA_MODEL_PRICES_JSON),
    notifier,
  });
}

/** The monthly paid-model ceiling in pounds: EUNOMIA_MONTHLY_CEILING_GBP, or the default (3). */
export function monthlyCeilingFromEnv(env: NodeJS.ProcessEnv): number {
  return Number(env.EUNOMIA_MONTHLY_CEILING_GBP) || DEFAULT_MONTHLY_CEILING_GBP;
}

/** Configured prices replace the defaults per model; a malformed setting stops start-up. */
export function pricesFromEnv(raw: string | undefined): Record<string, ModelPrice> {
  if (raw === undefined || raw.trim() === "") return { ...DEFAULT_MODEL_PRICES };
  const parsed = JSON.parse(raw) as Record<string, Partial<ModelPrice>>;
  const prices: Record<string, ModelPrice> = { ...DEFAULT_MODEL_PRICES };
  for (const [model, price] of Object.entries(parsed)) {
    if (
      typeof price.inputPerMillion !== "number" ||
      typeof price.outputPerMillion !== "number" ||
      price.inputPerMillion < 0 ||
      price.outputPerMillion < 0
    ) {
      throw new Error(
        `EUNOMIA_MODEL_PRICES_JSON: "${model}" needs inputPerMillion and outputPerMillion`,
      );
    }
    prices[model] = {
      inputPerMillion: price.inputPerMillion,
      outputPerMillion: price.outputPerMillion,
    };
  }
  return prices;
}
