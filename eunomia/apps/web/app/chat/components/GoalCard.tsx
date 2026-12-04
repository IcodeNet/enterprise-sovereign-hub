"use client";

import { useEffect, useRef, useState } from "react";
import {
  ACCESS_NEEDS,
  checkGoalForm,
  EMPTY_GOAL_FORM,
  formFromGoal,
  GOAL_PURPOSES,
  goalSummary,
  type AccessNeed,
  type GoalForm,
  type GoalPurpose,
} from "../model/goal";
import type { RiskProfile } from "../model/types";
import { useDismiss } from "../hooks/useDismiss";
import type { GoalState } from "../hooks/useGoal";
import styles from "../page.module.css";

const RISK_PROFILES: Record<RiskProfile, string> = {
  conservative: "More in instant and easy access",
  balanced: "A mix of access and fixed terms",
  growth: "More in longer fixed terms",
};

/**
 * Asks from elsewhere on the page: a suggested goal the customer said yes to
 * (open the card with it, saved as confirmed from that turn), or a chat
 * request to change or remove the goal (open the card, or its removal question).
 */
export type GoalRequest =
  | { kind: "suggested"; purpose: GoalPurpose; fromTraceId: string; nonce: number }
  | { kind: "change" | "remove"; nonce: number };

type Props = {
  state: GoalState;
  request?: GoalRequest | null;
  /** Today as YYYY-MM-DD; passed in so the page decides the clock, not the card. */
  today: string;
};

/**
 * Eunomia asks for the customer's goal first (owner decision 2026-11-04): a
 * header button, always in view, that says "Set your savings goal" until one
 * is saved and the goal itself after. It opens a pop-out like the other
 * header menus, so the chat keeps its room on a laptop screen. The card uses
 * the same risk profiles as the consent card, so the customer meets one set
 * of words.
 */
export function GoalCard({ state, today, request = null }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<GoalForm>(EMPTY_GOAL_FORM);
  const [problems, setProblems] = useState<string[]>([]);
  const [confirmRemove, setConfirmRemove] = useState(false);
  /** Set when the card was opened from a suggestion: the turn that suggested it, for the audit. */
  const [confirmedFrom, setConfirmedFrom] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!request) return;
    setProblems([]);
    setIsOpen(true);
    if (request.kind === "suggested") {
      setForm({ ...EMPTY_GOAL_FORM, purpose: request.purpose });
      setConfirmedFrom(request.fromTraceId);
      setEditing(true);
    } else if (request.kind === "remove" && state.goal) {
      setEditing(false);
      setConfirmRemove(true);
    } else {
      setForm(state.goal ? formFromGoal(state.goal) : EMPTY_GOAL_FORM);
      setConfirmedFrom(null);
      setEditing(true);
    }
    // Only a new request opens the card; the goal changing under it must not.
  }, [request]);
  useDismiss(
    containerRef,
    () => isOpen,
    () => close(),
  );

  if (state.goal === undefined) return null;
  const goal = state.goal;

  function close() {
    setIsOpen(false);
    setEditing(false);
    setConfirmRemove(false);
    setProblems([]);
    setConfirmedFrom(null);
  }

  function startEditing() {
    setForm(goal ? formFromGoal(goal) : EMPTY_GOAL_FORM);
    setProblems([]);
    setEditing(true);
  }

  function update<K extends keyof GoalForm>(key: K, value: GoalForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  return (
    <div ref={containerRef} className={styles.guideControl}>
      <button
        type="button"
        className={goal ? styles.guideMenuItem : `${styles.guideMenuItem} ${styles.goalButtonAsk}`}
        aria-expanded={isOpen}
        aria-controls="eunomia-goal-panel"
        data-testid="goal-button"
        onClick={() => {
          if (isOpen) return close();
          setIsOpen(true);
          // No goal yet: go straight to the card.
          if (!goal) startEditing();
        }}
      >
        <span className={styles.guideMenuLabel}>
          {goal ? `Your goal: ${goalSummary(goal)}` : "Set your savings goal"}
        </span>
      </button>

      <section
        id="eunomia-goal-panel"
        className={`${styles.terminologyPanel} ${styles.goalPanel}`}
        data-testid="goal-panel"
        aria-label="Your savings goal"
        hidden={!isOpen}
      >
        {editing ? (
          goalForm()
        ) : goal ? (
          <div className={styles.goalSaved}>
            <h3 className={styles.toolResultTitle}>Your goal</h3>
            <p className={styles.consentStatement}>{goalSummary(goal)}</p>
            {confirmRemove ? (
              <div className={styles.consentFooter}>
                <span>Remove your goal?</span>
                <span className={styles.goalStripActions}>
                  <button type="button" onClick={() => setConfirmRemove(false)}>
                    Keep it
                  </button>
                  <button
                    type="button"
                    disabled={state.saving}
                    onClick={async () => {
                      if (await state.withdraw()) close();
                    }}
                  >
                    Yes, remove it
                  </button>
                </span>
              </div>
            ) : (
              <div className={styles.consentFooter}>
                <button type="button" className="eu-button" onClick={() => setConfirmRemove(true)}>
                  Remove
                </button>
                <button
                  type="button"
                  className="eu-button"
                  data-variant="primary"
                  onClick={startEditing}
                >
                  Change
                </button>
              </div>
            )}
            {state.error ? (
              <p className={styles.errorText} role="alert">
                {state.error}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );

  function goalForm() {
    return (
      <form
        className={styles.consentCard}
        data-testid="goal-card"
        aria-label="Your goal"
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          const check = checkGoalForm(form, today);
          if (!check.ok) {
            setProblems(check.problems);
            return;
          }
          setProblems([]);
          const input = confirmedFrom
            ? { ...check.input, source: "confirmed" as const, fromTraceId: confirmedFrom }
            : check.input;
          if (await state.save(input)) close();
        }}
      >
        <h3 className={styles.toolResultTitle}>What are you saving for?</h3>
        <p className={styles.consentStatement}>
          Your goal is saved to your profile. You can change or remove it at any time.
        </p>

        <fieldset className={styles.consentProfiles}>
          <legend>Your goal</legend>
          {(Object.keys(GOAL_PURPOSES) as GoalPurpose[]).map((purpose) => (
            <label key={purpose} className={styles.consentOption}>
              <input
                type="radio"
                name="goal-purpose"
                value={purpose}
                checked={form.purpose === purpose}
                onChange={() => update("purpose", purpose)}
              />
              <span>{GOAL_PURPOSES[purpose]}</span>
            </label>
          ))}
        </fieldset>
        {form.purpose === "other" ? (
          <label className={styles.goalField}>
            <span>In a few words</span>
            <input
              type="text"
              maxLength={200}
              value={form.note}
              onChange={(event) => update("note", event.target.value)}
            />
          </label>
        ) : null}

        <div className={styles.goalFieldRow}>
          <label className={styles.goalField}>
            <span>Amount (£)</span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="20,000"
              value={form.amount}
              onChange={(event) => update("amount", event.target.value)}
            />
          </label>
          <label className={styles.goalField}>
            <span>By</span>
            <input
              type="date"
              min={today}
              value={form.targetDate}
              onChange={(event) => update("targetDate", event.target.value)}
            />
          </label>
        </div>

        <label className={styles.goalField}>
          <span>When might you need the money?</span>
          <select
            value={form.accessNeed ?? ""}
            onChange={(event) =>
              update("accessNeed", (event.target.value || null) as AccessNeed | null)
            }
          >
            <option value="">Choose one</option>
            {(Object.keys(ACCESS_NEEDS) as AccessNeed[]).map((need) => (
              <option key={need} value={need}>
                {ACCESS_NEEDS[need]}
              </option>
            ))}
          </select>
        </label>

        <fieldset className={styles.consentProfiles}>
          <legend>Risk profile</legend>
          {(Object.keys(RISK_PROFILES) as RiskProfile[]).map((profile) => (
            <label key={profile} className={styles.consentOption}>
              <input
                type="radio"
                name="goal-risk-profile"
                value={profile}
                checked={form.riskProfile === profile}
                onChange={() => update("riskProfile", profile)}
              />
              <span>
                <strong>{profile[0]?.toUpperCase() + profile.slice(1)}</strong>
                <small>{RISK_PROFILES[profile]}</small>
              </span>
            </label>
          ))}
        </fieldset>

        <label className={styles.consentOption}>
          <input
            type="checkbox"
            checked={form.includeIsa}
            onChange={(event) => update("includeIsa", event.target.checked)}
          />
          <span>Include ISA products</span>
        </label>

        {problems.length > 0 || state.error ? (
          <ul className={styles.goalProblems} role="alert" data-testid="goal-problems">
            {[...problems, ...(state.error ? [state.error] : [])].map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}

        <div className={styles.consentFooter}>
          <button type="button" className="eu-button" onClick={close}>
            Not now
          </button>
          <button
            type="submit"
            className="eu-button"
            data-variant="primary"
            disabled={state.saving}
          >
            {state.saving ? "Saving" : "Save my goal"}
          </button>
        </div>
      </form>
    );
  }
}
