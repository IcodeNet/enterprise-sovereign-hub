import { useRef } from "react";
import { useDetailsDismiss } from "../hooks/useDismiss";
import styles from "../page.module.css";
import type { DemoProfile } from "../model/demo-profiles";

type Props = {
  label: string;
  people: DemoProfile[];
  activeProfile: DemoProfile | undefined;
  tokenInput: string;
  onTokenInputChange: (value: string) => void;
  onCommitToken: () => void;
  onSelectProfile: (token: string) => void;
};

/** "Alex Morgan" -> "AM": the customer is recognisable at a glance in the header. */
function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

export function DemoAccessControl({
  label,
  people,
  activeProfile,
  tokenInput,
  onTokenInputChange,
  onCommitToken,
  onSelectProfile,
}: Props) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useDetailsDismiss(detailsRef);

  return (
    <details ref={detailsRef} className={styles.accessControl} data-testid="demo-access-control">
      <summary className={styles.accessSummary}>
        <span className={styles.accessSummaryLabel}>{label}</span>
        {activeProfile ? (
          <span className={styles.profileAvatar} aria-hidden="true">
            {initials(activeProfile.name)}
          </span>
        ) : null}
        <span className={styles.accessTokenPreview}>{activeProfile?.name ?? "Custom token"}</span>
      </summary>
      <div className={styles.accessPopover}>
        <label className={styles.accessLabel}>
          <span>{label}</span>
          <select
            className="eu-input"
            aria-label={label}
            value={activeProfile?.token ?? ""}
            onChange={(event) => {
              if (event.target.value) onSelectProfile(event.target.value);
            }}
          >
            <option value="">Custom token</option>
            {people.map((profile) => (
              <option key={profile.customerId} value={profile.token}>
                {profile.name} · {profile.line}
              </option>
            ))}
          </select>
        </label>
        {activeProfile ? (
          <p className={styles.accessHelp} data-testid="demo-profile-summary">
            {activeProfile.detail}
          </p>
        ) : null}
        <label className={styles.accessLabel}>
          <span>Bearer token</span>
          <input
            className="eu-input"
            value={tokenInput}
            aria-label="Bearer token"
            onChange={(event) => onTokenInputChange(event.target.value)}
            onBlur={onCommitToken}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onCommitToken();
              }
            }}
            placeholder="demo-customer-001"
          />
        </label>
        <p className={styles.accessHelp}>Switch the token to see the assistant as someone else.</p>
      </div>
    </details>
  );
}
