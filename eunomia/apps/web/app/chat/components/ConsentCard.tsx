"use client";

import { useState } from "react";
import type { ConsentRequest, GivenConsent, RiskProfile } from "../model/types";
import styles from "../page.module.css";

type Props = {
  request: ConsentRequest;
  /** True while any turn is in flight, so a second click cannot double-send. */
  busy: boolean;
  onConsent: (consent: GivenConsent) => void;
};

const PROFILE_HINTS: Record<RiskProfile, string> = {
  conservative: "More in instant and easy access",
  balanced: "A mix of access and fixed terms",
  growth: "More in longer fixed terms",
};

/**
 * Consent is given here, with a ticked box and a chosen risk profile, never by
 * typing or by a suggestion pill. Continue stays disabled until both are set,
 * and the card locks once sent, so one card can only give one consent.
 */
export function ConsentCard({ request, busy, onConsent }: Props) {
  const [agreed, setAgreed] = useState(false);
  const [riskProfile, setRiskProfile] = useState<RiskProfile | null>(null);
  const [includeIsa, setIncludeIsa] = useState(false);
  const [sent, setSent] = useState(false);
  const ready = agreed && riskProfile !== null && !busy && !sent;

  return (
    <form
      className={styles.consentCard}
      data-testid="consent-card"
      aria-label="Your consent"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || riskProfile === null) return;
        setSent(true);
        onConsent({
          type: request.type,
          accepted: true,
          version: request.version,
          riskProfile,
          includeIsa,
        });
      }}
    >
      <h3 className={styles.toolResultTitle}>Your consent</h3>
      <p className={styles.consentStatement}>{request.statement}</p>

      <fieldset className={styles.consentProfiles} disabled={sent}>
        <legend>Risk profile</legend>
        {request.riskProfiles.map((profile) => (
          <label key={profile} className={styles.consentOption}>
            <input
              type="radio"
              name="risk-profile"
              value={profile}
              checked={riskProfile === profile}
              onChange={() => setRiskProfile(profile as RiskProfile)}
            />
            <span>
              <strong>{profile[0]?.toUpperCase() + profile.slice(1)}</strong>
              <small>{PROFILE_HINTS[profile as RiskProfile] ?? ""}</small>
            </span>
          </label>
        ))}
      </fieldset>

      <label className={styles.consentOption}>
        <input
          type="checkbox"
          checked={includeIsa}
          disabled={sent}
          onChange={(event) => setIncludeIsa(event.target.checked)}
        />
        <span>Include ISA products</span>
      </label>

      <label className={`${styles.consentOption} ${styles.consentAgree}`}>
        <input
          type="checkbox"
          checked={agreed}
          disabled={sent}
          onChange={(event) => setAgreed(event.target.checked)}
          data-testid="consent-agree"
        />
        <span>I agree to the statement above</span>
      </label>

      <div className={styles.consentFooter}>
        <small className={styles.consentVersion}>Wording {request.version}</small>
        <button type="submit" className="eu-button" data-variant="primary" disabled={!ready}>
          {sent ? "Consent sent" : "Continue"}
        </button>
      </div>
    </form>
  );
}
