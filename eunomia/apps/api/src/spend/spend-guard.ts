/**
 * Denial-of-wallet guard (plan, "Cloud demo and denial of wallet"). Nobody,
 * whether an invitee, an attacker or a bug, can run up the paid-model bill:
 *
 * 1. Each access code (sign-in token) has a daily allowance of paid-model
 *    turns, reserved before the turn runs, so a burst of parallel requests
 *    cannot overshoot it.
 * 2. The month has a spend ceiling, counted after each turn from the real
 *    token usage (a turn can make several model calls). Once crossed, every
 *    turn is served by the offline model and the owner is told once.
 * 3. A model with no known price counts as unaffordable: spend that cannot
 *    be counted cannot be capped.
 *
 * Local Ollama models cost nothing and are never gated. Every refusal fails
 * closed: the turn still gets the offline reply, never an error.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { LlmCall } from "../agent/llm-call.js";
import { catalogueGbpPrices } from "../agent/model-catalogue.js";
import type { JsonRecordStore } from "../shared/json-record-store.js";
import { SerialQueue } from "../shared/serial-queue.js";

export type SpendRefusal =
  | "not_invited"
  | "code_revoked"
  | "daily_allowance_used"
  | "monthly_ceiling_reached";

export interface SpendDecision {
  paidAllowed: boolean;
  reason: SpendRefusal | null;
}

export interface SpendGuard {
  /** Reserves one paid-model turn for this caller, or says why not. */
  reserve(principalId: string): Promise<SpendDecision>;
  /** Adds the real cost of a turn's model calls to the month. */
  record(calls: readonly LlmCall[]): Promise<void>;
  /** A paid model with no known price is refused: its spend could not be counted. */
  isPriced(model: string): boolean;
}

/** No guard: unit tests, where no real provider is ever called. */
export const unguardedSpend: SpendGuard = {
  reserve: async () => ({ paidAllowed: true, reason: null }),
  record: async () => undefined,
  isPriced: () => true,
};

/** One invited person's access, kept in the invites file, keyed by the hash of their code. */
export interface Invite {
  /** Who the code was given to, for the owner's own records. */
  label: string;
  dailyPaidTurns: number;
  revoked?: boolean;
}

export interface InviteSource {
  get(principalId: string): Promise<Invite | null>;
}

/**
 * Reads the invites file on every check, so revoking a code or changing an
 * allowance takes effect on the next turn with no restart. A missing or
 * unreadable file means nobody is invited (fail closed).
 */
export class FileInviteSource implements InviteSource {
  public constructor(private readonly path: string) {}

  public async get(principalId: string): Promise<Invite | null> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as Record<string, Invite>;
      const invite = parsed[principalId];
      return invite && Number.isInteger(invite.dailyPaidTurns) ? invite : null;
    } catch {
      return null;
    }
  }
}

/** Every code gets the same allowance: for development, where everyone is the developer. */
export function everyoneInvited(dailyPaidTurns: number): InviteSource {
  return { get: async () => ({ label: "development", dailyPaidTurns }) };
}

/**
 * The id a caller is counted under: a hash of their sign-in token, so the
 * token itself never reaches the ledger, a log or a trace.
 */
export function principalIdForToken(tokenId: string): string {
  return `code:${createHash("sha256").update(tokenId).digest("hex").slice(0, 16)}`;
}

/** Price per million tokens, in pounds. */
export interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
}

/**
 * OpenAI list prices from the model catalogue (agent/model-catalogue.ts,
 * checked 2026-11-06), converted at about 0.8 GBP per USD. Override with
 * EUNOMIA_MODEL_PRICES_JSON; Azure deployments have no default, so they stay
 * off until priced.
 */
export const DEFAULT_MODEL_PRICES: Record<string, ModelPrice> = catalogueGbpPrices();

export function isFreeModel(model: string): boolean {
  return model.startsWith("ollama:");
}

/** Cost of one call in pounds; null when the model has no price (so it cannot be capped). */
export function callCostGbp(call: LlmCall, prices: Record<string, ModelPrice>): number | null {
  if (isFreeModel(call.model)) return 0;
  const price = prices[call.model];
  if (price === undefined) return null;
  return (
    ((call.tokensIn ?? 0) * price.inputPerMillion +
      (call.tokensOut ?? 0) * price.outputPerMillion) /
    1_000_000
  );
}

/** Ledger rows: turns reserved per code per day, and spend per month. */
export type LedgerRecord =
  | { kind: "turns"; day: string; principalId: string; count: number }
  | { kind: "spend"; month: string; gbp: number; notified: boolean };

export interface SpendNotifier {
  /** Called once per month, when the ceiling is first crossed. */
  ceilingReached(details: { month: string; spentGbp: number; ceilingGbp: number }): void;
}

/**
 * Where the counts are kept (roadmap 11a): a record file without a
 * database, Postgres with one. Each step is one atomic operation, so two
 * servers cannot both take the last paid turn of the day.
 */
export interface SpendLedger {
  monthSpendGbp(month: string): Promise<number>;
  /** Takes one paid turn for the principal today if fewer than `limit` were taken. */
  reserveTurn(day: string, principalId: string, limit: number): Promise<boolean>;
  /** Adds spend for the month; `crossed` is true only for the call that first passes the ceiling. */
  addSpend(
    month: string,
    gbp: number,
    ceilingGbp: number,
  ): Promise<{ spentGbp: number; crossed: boolean }>;
}

/** The counts in a record file (before 11a; still used without a database). */
export class JsonSpendLedger implements SpendLedger {
  private readonly queue = new SerialQueue();

  public constructor(private readonly store: JsonRecordStore<LedgerRecord>) {}

  public async monthSpendGbp(month: string) {
    const spend = (await this.store.list()).find(
      (r): r is Extract<LedgerRecord, { kind: "spend" }> => r.kind === "spend" && r.month === month,
    );
    return spend?.gbp ?? 0;
  }

  public async reserveTurn(day: string, principalId: string, limit: number) {
    return this.queue.run(async () => {
      const records = await this.store.list();
      const turns = records.find(
        (r): r is Extract<LedgerRecord, { kind: "turns" }> =>
          r.kind === "turns" && r.day === day && r.principalId === principalId,
      );
      if ((turns?.count ?? 0) >= limit) return false;
      if (turns) turns.count += 1;
      else records.push({ kind: "turns", day, principalId, count: 1 });
      // Only today's turn rows are kept; older ones are no longer needed.
      await this.store.save(records.filter((r) => r.kind === "spend" || r.day === day));
      return true;
    });
  }

  public async addSpend(month: string, gbp: number, ceilingGbp: number) {
    return this.queue.run(async () => {
      const records = await this.store.list();
      let spend = records.find(
        (r): r is Extract<LedgerRecord, { kind: "spend" }> =>
          r.kind === "spend" && r.month === month,
      );
      if (spend === undefined) {
        spend = { kind: "spend", month, gbp: 0, notified: false };
        records.push(spend);
      }
      spend.gbp += gbp;
      const crossed = spend.gbp >= ceilingGbp && !spend.notified;
      if (crossed) spend.notified = true;
      await this.store.save(records.filter((r) => r.kind === "turns" || r.month === month));
      return { spentGbp: spend.gbp, crossed };
    });
  }
}

export interface LedgerSpendGuardOptions {
  invites: InviteSource;
  /** A record file (wrapped) or any SpendLedger, e.g. Postgres. */
  ledger: JsonRecordStore<LedgerRecord> | SpendLedger;
  monthlyCeilingGbp: number;
  prices: Record<string, ModelPrice>;
  notifier: SpendNotifier;
  now?: () => Date;
}

export class LedgerSpendGuard implements SpendGuard {
  private readonly now: () => Date;
  private readonly ledger: SpendLedger;

  public constructor(private readonly options: LedgerSpendGuardOptions) {
    this.now = options.now ?? (() => new Date());
    this.ledger =
      "reserveTurn" in options.ledger ? options.ledger : new JsonSpendLedger(options.ledger);
  }

  public async reserve(principalId: string): Promise<SpendDecision> {
    const invite = await this.options.invites.get(principalId);
    if (invite === null) return refuse("not_invited");
    if (invite.revoked === true) return refuse("code_revoked");
    const month = monthOf(this.now());
    if ((await this.ledger.monthSpendGbp(month)) >= this.options.monthlyCeilingGbp) {
      return refuse("monthly_ceiling_reached");
    }
    const taken = await this.ledger.reserveTurn(
      dayOf(this.now()),
      principalId,
      invite.dailyPaidTurns,
    );
    return taken ? { paidAllowed: true, reason: null } : refuse("daily_allowance_used");
  }

  public isPriced(model: string): boolean {
    return isFreeModel(model) || this.options.prices[model] !== undefined;
  }

  public async record(calls: readonly LlmCall[]): Promise<void> {
    let costGbp = 0;
    for (const call of calls) {
      // A failed call may still have been billed; count whatever usage it reported.
      costGbp += callCostGbp(call, this.options.prices) ?? 0;
    }
    if (costGbp === 0) return;
    const month = monthOf(this.now());
    const { spentGbp, crossed } = await this.ledger.addSpend(
      month,
      costGbp,
      this.options.monthlyCeilingGbp,
    );
    if (crossed) {
      this.options.notifier.ceilingReached({
        month,
        spentGbp,
        ceilingGbp: this.options.monthlyCeilingGbp,
      });
    }
  }
}

function refuse(reason: SpendRefusal): SpendDecision {
  return { paidAllowed: false, reason };
}

/** Days and months in UTC, so the allowance resets at the same moment wherever the server runs. */
function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function monthOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}
