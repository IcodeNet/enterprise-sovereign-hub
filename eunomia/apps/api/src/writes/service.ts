/**
 * Runs a platform write (docs/platform-tools.md, Writes), in two halves:
 *
 * 1. offer: a turn asked for it. The card lists what it applies to (the
 *    customer's accounts, a resident's collections), from the platform's
 *    own data, and is recorded as "offered".
 *    Nothing is sent. A model never takes part.
 * 2. confirm: the customer pressed Confirm on that card. One signed request
 *    goes to the platform, keyed by the write's id; the platform's answer
 *    (done or refused) is what the customer is told. No answer, or one we
 *    cannot read, is "unconfirmed", never "done". Pressing again sends the
 *    same key, so the platform makes the change once however often it is
 *    asked.
 *
 * No reviewer (owner, 2026-11-27): the customer asked for it, it is their
 * own account, and their press on the card is the consent.
 */
import { z } from "zod";
import type { SavingsStore } from "@eunomia/tools";
import type { DomainPack } from "../domain/domain-pack.js";
import { fillWording, writeSpecs, type WriteSpec } from "../domain/writes.js";
import type { WriteSink } from "../platform/tool-bindings.js";
import type { RealtimeEvent } from "../realtime/event-bus.js";
import { WRITE_KIND_CODE } from "./kinds.js";
import type { WriteOption, WriteRecord, WriteRepository, WriteStatus } from "./store.js";

/** How long a card can be confirmed: the accounts it shows were read when it was. */
export const OFFER_TTL_MS = 15 * 60_000;
/**
 * A request still "sending" after this has had its answer or lost it (the
 * whole call is limited to 5 s, outbound.ts): it reads as unconfirmed, so a
 * server that stopped mid-request never leaves the customer waiting.
 */
export const STALE_SENDING_MS = 30_000;
/**
 * How long an unconfirmed write may be sent again with its key. A platform
 * must keep a key at least this long (docs/platform-tools.md); after it, the
 * customer is asked to check their account instead.
 */
export const RETRY_WINDOW_MS = 24 * 60 * 60_000;

const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9/_-]{0,63}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The platform's answer; anything else (or anything more) is not read. */
const WriteAnswer = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("done"),
    reference: z.string().regex(REFERENCE),
    availableOn: z.string().regex(ISO_DATE).optional(),
    // The part the platform acted on; required when a part was asked for, and must match it.
    amountMinorUnits: z.number().int().positive().optional(),
  }),
  z.object({
    status: z.literal("refused"),
    // Shown to the customer as the platform wrote it: one plain line, no control characters.
    reason: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\p{Cc}]+$/u),
  }),
]);

/** What the web app shows as the card. */
export interface WriteCard {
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
     * Set when the customer may choose part of the whole, in pence: the
     * bank's smallest and largest part, and the whole. Null: the whole only.
     */
    part: { minMinorUnits: number; maxMinorUnits: number; wholeMinorUnits: number } | null;
  }>;
  confirmLabel: string;
  /** Set when the platform cannot undo the write once made. */
  warning: string | null;
  expiresAt: string;
}

/** A write as the customer may see it. */
export interface WriteView {
  writeId: string;
  write: string;
  /** "expired": an offered card past its time, never sent. */
  status: WriteStatus | "expired";
  accountId: string | null;
  /** The part the customer chose, in pence; null: the whole. */
  amountMinorUnits: number | null;
  /** The outcome in the pack's words; null while nothing has happened. */
  message: string | null;
  /** Whether pressing Confirm (again) would send: offered in time, or unconfirmed within the window. */
  canConfirm: boolean;
}

export type ConfirmOutcome =
  | { kind: "not_found" }
  | { kind: "expired"; view: WriteView }
  | { kind: "not_offered" }
  /** A part the card did not offer: outside the bank's limits, or none allowed. */
  | { kind: "amount_invalid"; part: { minMinorUnits: number; maxMinorUnits: number } | null }
  /** An unconfirmed write may be sent again only as it was: same account, same amount. */
  | { kind: "other_request"; view: WriteView }
  | { kind: "view"; view: WriteView };

/**
 * Who is asking about a write (issue #47). A partner, through the partner API,
 * reaches only writes whose card was shown in one of its own conversations.
 * The signed-in customer, through web chat, reaches every write of their own:
 * they are the customer, whichever channel showed the card. A write shown in
 * web chat has no partner, so no partner can reach it.
 */
export type WriteCaller = { partnerId: string } | { customer: "signed_in" };

/** Whether this caller may see or confirm this write (its customer is checked as well). */
function reaches(record: WriteRecord, customerId: string, by: WriteCaller): boolean {
  if (record.customerId !== customerId) return false;
  return "partnerId" in by ? record.partnerId === by.partnerId : by.customer === "signed_in";
}

export interface WriteServiceDeps {
  pack: DomainPack;
  /** The platform's bound writes; null: none (no write is ever offered). */
  sink: WriteSink | null;
  /**
   * The platform's own data for a customer; null: the sample data. The
   * signal, when given, is the turn's deadline: the reads stop waiting when
   * it passes.
   */
  savingsFor: ((customerId: string, signal?: AbortSignal) => () => Promise<SavingsStore>) | null;
  /** The platform's data reads for a customer, by tool (councils: listRecentCollections); absent: none. */
  readsFor?:
    | ((customerId: string, signal?: AbortSignal) => (tool: string) => Promise<unknown>)
    | null;
  now(): number;
  newId(): string;
  publish?(event: RealtimeEvent): void;
  log?: {
    info(obj: object, msg: string): void;
    warn(obj: object, msg: string): void;
  };
}

export class WriteService {
  public constructor(
    private readonly repository: WriteRepository,
    private readonly deps: WriteServiceDeps,
  ) {}

  /** Whether the platform bound this write and the core can run it. */
  public bound(write: string): boolean {
    return (
      this.deps.sink?.bound(write) === true &&
      write in WRITE_KIND_CODE &&
      write in writeSpecs(this.deps.pack)
    );
  }

  private spec(write: string): WriteSpec {
    const spec = writeSpecs(this.deps.pack)[write];
    if (!spec) throw new Error(`${write} is not a write of the ${this.deps.pack.domain} domain`);
    return spec;
  }

  /**
   * The card for a write the turn asked for, recorded as offered; or the
   * pack's "none" reply when nothing applies. A failed read throws, and the
   * turn fails closed ("I can't reach your account details").
   */
  public async offer(input: {
    customerId: string;
    write: string;
    traceId: string;
    /** The partner whose conversation shows the card (partner API); absent: web chat. */
    partnerId?: string;
    /**
     * The turn's deadline (E06 PR 3), passed to the reads that fill the card
     * (only reads: nothing is sent to the platform here), so a turn that runs
     * out of time stops waiting on them.
     */
    signal?: AbortSignal;
  }): Promise<{ kind: "card"; card: WriteCard; reply: string } | { kind: "none"; reply: string }> {
    const spec = this.spec(input.write);
    const kind = WRITE_KIND_CODE[input.write];
    if (!kind || !this.bound(input.write)) throw new Error(`${input.write} is not bound`);
    const now = this.deps.now();
    const options = await kind.options({
      customerId: input.customerId,
      asOf: new Date(now).toISOString().slice(0, 10),
      ...(this.deps.savingsFor
        ? { savings: this.deps.savingsFor(input.customerId, input.signal) }
        : {}),
      ...(this.deps.readsFor ? { read: this.deps.readsFor(input.customerId, input.signal) } : {}),
    });
    if (options.length === 0) return { kind: "none", reply: spec.none };
    // A pack with no wording for a part offers the whole only, whatever the bank allows.
    const offered: WriteOption[] = spec.optionPart
      ? options
      : options.map(({ part: _part, ...whole }) => whole);

    const undoable = this.deps.sink?.undoable(input.write) === true;
    const record: WriteRecord = {
      writeId: this.deps.newId(),
      customerId: input.customerId,
      ...(input.partnerId !== undefined ? { partnerId: input.partnerId } : {}),
      write: input.write,
      traceId: input.traceId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + OFFER_TTL_MS).toISOString(),
      status: "offered",
      options: offered,
      undoable,
      attempts: 0,
    };
    await this.repository.insert(record);
    this.deps.publish?.({
      type: "write_offered",
      customerId: input.customerId,
      traceId: input.traceId,
      timestamp: record.createdAt,
      message: `Write offered: ${input.write} (${offered.length} choice${offered.length === 1 ? "" : "s"}); nothing sent`,
    });
    return {
      kind: "card",
      reply: spec.offer,
      card: {
        writeId: record.writeId,
        write: input.write,
        title: spec.title,
        offer: spec.offer,
        legend: spec.legend,
        options: offered.map((option) => ({
          accountId: option.accountId,
          account: option.account,
          line: fillWording(option.part && spec.optionPart ? spec.optionPart : spec.option, {
            account: option.account,
            ...option.facts,
          }),
          part:
            option.part && option.wholeMinorUnits !== undefined
              ? { ...option.part, wholeMinorUnits: option.wholeMinorUnits }
              : null,
        })),
        confirmLabel: spec.confirmLabel,
        warning: undoable ? null : spec.notUndoable,
        expiresAt: record.expiresAt,
      },
    };
  }

  /**
   * The write as its customer may see it; null: no such write, another
   * customer's, or one this caller may not reach (another partner's, or web chat's).
   */
  public async view(
    customerId: string,
    writeId: string,
    by: WriteCaller,
  ): Promise<WriteView | null> {
    const record = await this.repository.get(writeId);
    if (!record || !reaches(record, customerId, by)) return null;
    return this.viewOf(record);
  }

  /**
   * The customer pressed Confirm on the card (or Try again after an
   * unconfirmed answer), for the account they chose and, where the card
   * offered one, the part of it: absent, or the whole, means the whole.
   */
  public async confirm(input: {
    customerId: string;
    writeId: string;
    accountId: string;
    amountMinorUnits?: number;
    /** Who relays the press; a write this caller may not reach reads as missing. */
    by: WriteCaller;
  }): Promise<ConfirmOutcome> {
    const record = await this.repository.get(input.writeId);
    if (!record || !reaches(record, input.customerId, input.by)) return { kind: "not_found" };
    const now = this.deps.now();
    const status = this.effectiveStatus(record, now);

    if (status === "done" || status === "refused" || status === "sending") {
      return { kind: "view", view: this.viewOf(record) };
    }
    if (status === "offered") {
      if (now > Date.parse(record.expiresAt)) {
        return { kind: "expired", view: this.viewOf(record) };
      }
      const option = record.options.find((o) => o.accountId === input.accountId);
      if (!option) return { kind: "not_offered" };
      const amount = partChosen(option, input.amountMinorUnits);
      if (amount !== undefined) {
        const part = option.part;
        if (!part || amount < part.minMinorUnits || amount > part.maxMinorUnits) {
          return { kind: "amount_invalid", part: part ?? null };
        }
      }
    } else {
      // Unconfirmed: only the same request may be sent again, with the same key.
      const option = record.options.find((o) => o.accountId === record.accountId);
      if (
        input.accountId !== record.accountId ||
        !option ||
        partChosen(option, input.amountMinorUnits) !== record.amountMinorUnits
      ) {
        return { kind: "other_request", view: this.viewOf(record) };
      }
      if (!this.withinRetryWindow(record, now)) return { kind: "view", view: this.viewOf(record) };
    }

    const chosen = record.options.find((o) => o.accountId === input.accountId)!;
    const amount = partChosen(chosen, input.amountMinorUnits);
    const sending: WriteRecord = {
      ...record,
      status: "sending",
      accountId: input.accountId,
      ...(amount !== undefined ? { amountMinorUnits: amount } : {}),
      attempts: record.attempts + 1,
      firstSentAt: record.firstSentAt ?? new Date(now).toISOString(),
      lastSentAt: new Date(now).toISOString(),
    };
    const claimed = await this.repository.update(sending, {
      status: record.status,
      attempts: record.attempts,
    });
    if (!claimed) {
      // Another press (or server) is sending it: show that one's state, send nothing.
      const current = await this.repository.get(record.writeId);
      return { kind: "view", view: this.viewOf(current ?? record) };
    }

    const finished = await this.send(sending);
    const saved = await this.repository.update(finished, {
      status: "sending",
      attempts: sending.attempts,
    });
    const current = saved ? finished : ((await this.repository.get(record.writeId)) ?? finished);
    this.deps.publish?.({
      type: "write_sent",
      customerId: record.customerId,
      traceId: record.traceId,
      timestamp: new Date(this.deps.now()).toISOString(),
      message: `Write ${record.write} sent (attempt ${sending.attempts}): ${finished.status}${finished.result?.reference ? `, reference ${finished.result.reference}` : ""}`,
    });
    return { kind: "view", view: this.viewOf(current) };
  }

  /** One signed request; its answer, or why there was none we could trust. */
  private async send(sending: WriteRecord): Promise<WriteRecord> {
    const spec = this.spec(sending.write);
    const option = sending.options.find((o) => o.accountId === sending.accountId)!;
    const kind = WRITE_KIND_CODE[sending.write]!;
    const facts = outcomeFacts(sending, option);
    const completedAt = () => new Date(this.deps.now()).toISOString();
    const unconfirmed = (failure: string): WriteRecord => ({
      ...sending,
      status: "unconfirmed",
      completedAt: completedAt(),
      result: { failure },
      message: fillWording(spec.unconfirmed, facts),
    });
    if (!this.deps.sink) return unconfirmed("not_bound");
    let data: unknown;
    try {
      ({ data } = await this.deps.sink.send(sending.write, {
        customerId: sending.customerId,
        optionField: kind.optionField,
        accountId: option.accountId,
        idempotencyKey: sending.writeId,
        ...(sending.amountMinorUnits !== undefined
          ? { amountMinorUnits: sending.amountMinorUnits }
          : {}),
      }));
    } catch (error) {
      const reason = (error as { reason?: string }).reason ?? "network";
      this.deps.log?.warn(
        { writeId: sending.writeId, write: sending.write, reason, attempt: sending.attempts },
        "write unconfirmed: no answer we could trust",
      );
      return unconfirmed(reason);
    }
    const answer = WriteAnswer.safeParse(data);
    if (!answer.success) {
      this.deps.log?.warn(
        { writeId: sending.writeId, write: sending.write, attempt: sending.attempts },
        "write unconfirmed: the platform's answer broke its schema",
      );
      return unconfirmed("answer_invalid");
    }
    if (
      answer.data.status === "done" &&
      sending.amountMinorUnits !== undefined &&
      answer.data.amountMinorUnits !== sending.amountMinorUnits
    ) {
      // A part was asked for; an answer that does not say it acted on that part could be the whole.
      this.deps.log?.warn(
        { writeId: sending.writeId, write: sending.write, attempt: sending.attempts },
        "write unconfirmed: the platform's answer did not confirm the part asked for",
      );
      return unconfirmed("amount_not_confirmed");
    }
    if (answer.data.status === "done") {
      const availableOn = answer.data.availableOn
        ? kind.formatDate(answer.data.availableOn)
        : (option.facts.availableOn ?? "");
      this.deps.log?.info(
        { writeId: sending.writeId, write: sending.write, reference: answer.data.reference },
        "write done",
      );
      return {
        ...sending,
        status: "done",
        completedAt: completedAt(),
        result: {
          reference: answer.data.reference,
          ...(answer.data.availableOn ? { availableOn: answer.data.availableOn } : {}),
          ...(answer.data.amountMinorUnits !== undefined
            ? { amountMinorUnits: answer.data.amountMinorUnits }
            : {}),
        },
        message: fillWording(spec.done, {
          ...facts,
          availableOn,
          reference: answer.data.reference,
        }),
      };
    }
    this.deps.log?.info({ writeId: sending.writeId, write: sending.write }, "write refused");
    return {
      ...sending,
      status: "refused",
      completedAt: completedAt(),
      result: { reason: answer.data.reason },
      message: fillWording(spec.refused, { ...facts, reason: answer.data.reason }),
    };
  }

  private effectiveStatus(record: WriteRecord, now: number): WriteStatus {
    if (
      record.status === "sending" &&
      now - Date.parse(record.lastSentAt ?? record.createdAt) > STALE_SENDING_MS
    ) {
      return "unconfirmed";
    }
    return record.status;
  }

  private withinRetryWindow(record: WriteRecord, now: number): boolean {
    return now - Date.parse(record.firstSentAt ?? record.createdAt) <= RETRY_WINDOW_MS;
  }

  private viewOf(record: WriteRecord): WriteView {
    const now = this.deps.now();
    const status = this.effectiveStatus(record, now);
    const expired = status === "offered" && now > Date.parse(record.expiresAt);
    const option = record.options.find((o) => o.accountId === record.accountId);
    // A request lost mid-way (server stopped) has no message saved: it reads as unconfirmed.
    const message =
      status === "unconfirmed" && record.status === "sending" && option
        ? fillWording(this.spec(record.write).unconfirmed, outcomeFacts(record, option))
        : (record.message ?? null);
    return {
      writeId: record.writeId,
      write: record.write,
      status: expired ? "expired" : status,
      accountId: record.accountId ?? null,
      amountMinorUnits: record.amountMinorUnits ?? null,
      message,
      canConfirm:
        (status === "offered" && !expired) ||
        (status === "unconfirmed" && this.withinRetryWindow(record, now)),
    };
  }
}

/**
 * The values an outcome's wording is filled from: the choice's own facts
 * (a collection's bins and day), its name, and the amount sent, where the
 * write has one (the part chosen, or the whole).
 */
function outcomeFacts(record: WriteRecord, option: WriteOption): Record<string, string> {
  const minorUnits = record.amountMinorUnits ?? option.wholeMinorUnits;
  const formatAmount = WRITE_KIND_CODE[record.write]?.formatAmount;
  return {
    ...option.facts,
    account: option.account,
    ...(formatAmount && minorUnits !== undefined ? { amount: formatAmount(minorUnits) } : {}),
  };
}

/** The part a press asks for, in pence; undefined: the whole (nothing given, or the whole itself). */
function partChosen(option: WriteOption, amountMinorUnits: number | undefined): number | undefined {
  return amountMinorUnits === undefined || amountMinorUnits === option.wholeMinorUnits
    ? undefined
    : amountMinorUnits;
}
