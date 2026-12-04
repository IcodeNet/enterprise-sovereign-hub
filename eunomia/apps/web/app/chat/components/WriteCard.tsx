"use client";

import { useState } from "react";
import { formatPence, partFromInput, type WriteOutcome, type WriteRequest } from "../model/writes";
import styles from "../page.module.css";

type Props = {
  request: WriteRequest;
  /** Sends the press to the API; resolves with what the card should show. */
  onConfirm: (
    writeId: string,
    accountId: string,
    amountMinorUnits?: number,
  ) => Promise<WriteOutcome>;
};

/**
 * A change on the customer's account (giving notice, reporting a missed bin)
 * is made only from this card: the customer picks the account or collection
 * and presses the button. Typing "yes"
 * in the chat never confirms it. While a press is on its way the button is
 * locked; once the platform has answered, the card shows that answer and
 * locks for good. "Try again" appears only when the answer never came, and
 * it sends the same request, which can only be made once.
 *
 * Where the bank lets the customer give notice on part of the balance, the
 * card asks "the whole, or part of it?" and checks the amount against the
 * bank's limits before the button can be pressed (the API checks it again).
 * Once a request has been sent, its account and amount are fixed: a retry is
 * the same request, never a new one.
 */
export function WriteCard({ request, onConfirm }: Props) {
  const onlyOption = request.options.length === 1 ? request.options[0]!.accountId : null;
  const [accountId, setAccountId] = useState<string | null>(onlyOption);
  const [wantsPart, setWantsPart] = useState(false);
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<WriteOutcome | null>(null);

  const chosen = request.options.find((option) => option.accountId === accountId) ?? null;
  const part = chosen?.part ?? null;
  const read = part !== null && wantsPart ? partFromInput(typed, part) : null;
  const locked = outcome !== null && !outcome.canConfirm;
  // Nothing has been sent yet (or the API sent nothing): the choice may still change.
  const choosing = !sending && (outcome === null || outcome.status === "not_sent");
  const ready = chosen !== null && !sending && !locked && (read === null || read.ok);
  const amountError = typed !== "" && read !== null && !read.ok ? read.error : null;
  const errorId = `write-${request.writeId}-amount-error`;

  return (
    <form
      className={styles.consentCard}
      data-testid="write-card"
      aria-label={request.title}
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || chosen === null) return;
        const amount = read?.ok ? read.amountMinorUnits : undefined;
        setSending(true);
        void onConfirm(request.writeId, chosen.accountId, amount).then((result) => {
          setOutcome(result);
          setSending(false);
        });
      }}
    >
      <h3 className={styles.toolResultTitle}>{request.title}</h3>

      <fieldset className={styles.consentProfiles} disabled={!choosing}>
        <legend>{request.legend}</legend>
        {request.options.map((option) => (
          <label key={option.accountId} className={styles.consentOption}>
            <input
              type="radio"
              name={`write-${request.writeId}`}
              value={option.accountId}
              checked={accountId === option.accountId}
              onChange={() => {
                setAccountId(option.accountId);
                setWantsPart(false);
              }}
            />
            <span>
              <strong>{option.account}</strong>
              <small>{option.line}</small>
            </span>
          </label>
        ))}
      </fieldset>

      {part ? (
        <fieldset
          className={styles.consentProfiles}
          disabled={!choosing}
          data-testid="write-amount"
        >
          <legend>How much</legend>
          <label className={styles.consentOption}>
            <input
              type="radio"
              name={`write-${request.writeId}-amount`}
              checked={!wantsPart}
              onChange={() => setWantsPart(false)}
            />
            <span>
              <strong>The whole {formatPence(part.wholeMinorUnits)}</strong>
            </span>
          </label>
          <label className={styles.consentOption}>
            <input
              type="radio"
              name={`write-${request.writeId}-amount`}
              checked={wantsPart}
              onChange={() => setWantsPart(true)}
            />
            <span>
              <strong>Part of it</strong>
              <small>
                From {formatPence(part.minMinorUnits)} to {formatPence(part.maxMinorUnits)}
              </small>
            </span>
          </label>
          {wantsPart ? (
            <label className={styles.consentOption}>
              <span>
                <strong>Amount in pounds</strong>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  aria-invalid={amountError !== null}
                  aria-describedby={amountError ? errorId : undefined}
                />
                {amountError ? (
                  <small id={errorId} role="alert">
                    {amountError}
                  </small>
                ) : null}
              </span>
            </label>
          ) : null}
        </fieldset>
      ) : null}

      {request.warning ? <p className={styles.consentStatement}>{request.warning}</p> : null}

      {outcome ? (
        <p
          className={styles.consentStatement}
          role="status"
          data-testid="write-outcome"
          data-status={outcome.status}
        >
          {outcome.message}
        </p>
      ) : null}

      <div className={styles.consentFooter}>
        <small className={styles.consentVersion}>Nothing is sent until you press the button.</small>
        <button type="submit" className="eu-button" data-variant="primary" disabled={!ready}>
          {sending
            ? "Sending…"
            : outcome?.canConfirm && outcome.status !== "not_sent"
              ? "Try again"
              : locked
                ? "Sent"
                : request.confirmLabel}
        </button>
      </div>
    </form>
  );
}
