import { useState, type FormEvent } from "react";
import { staffOnlyMessage, type AdminAccess } from "../model/admin-access";
import styles from "../admin.module.css";

type Props = {
  access: AdminAccess;
  /** Where "Sign in" goes when sign-in is on; it brings the person back to this page. */
  signInHref: string;
  /** Called with the typed token when sign-in is off and the person submits it. */
  onToken: (token: string) => void;
  /** Called by "Change token" (sign-in off, a customer's token refused): the token field comes back. */
  onChangeToken: () => void;
  /** Called by "Retry" when the request for the session failed. */
  onRetry: () => void;
};

/**
 * What everyone who is not staff sees on `/admin`: a plain "Staff only"
 * section, with no staff data at all. Depending on why, it offers a sign-in
 * link (sign-in on), a token field (sign-in off), "Change token" after a
 * customer's token was refused (sign-in off), "Retry" when the session could
 * not be read, or a way back to the chat.
 */
export function StaffOnlyNotice({ access, signInHref, onToken, onChangeToken, onRetry }: Props) {
  const [typed, setTyped] = useState("");
  const message = staffOnlyMessage(access);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onToken(typed.trim());
  }

  return (
    <section
      className={styles.card}
      aria-labelledby="staff-only-heading"
      data-testid="admin-staff-only"
      data-access={access.kind}
    >
      <h2 id="staff-only-heading" className={styles.cardTitle}>
        Staff only
      </h2>
      <p
        role={
          access.kind === "checking"
            ? "status"
            : access.kind === "session-failed"
              ? "alert"
              : undefined
        }
        data-testid="admin-message"
      >
        {message}
      </p>
      {access.kind === "session-failed" ? (
        <button type="button" className="eu-button" onClick={onRetry} data-testid="admin-retry">
          Retry
        </button>
      ) : null}
      {access.kind === "not-staff" && access.canChangeToken ? (
        <button
          type="button"
          className="eu-button"
          onClick={() => {
            setTyped("");
            onChangeToken();
          }}
          data-testid="admin-change-token"
        >
          Change token
        </button>
      ) : null}
      {access.kind === "signed-out" ? (
        <a className="eu-button" href={signInHref} data-testid="admin-sign-in">
          Sign in
        </a>
      ) : null}
      {access.kind === "needs-token" ? (
        <form className={styles.tokenForm} onSubmit={submit} data-testid="admin-token-form">
          <label className={styles.tokenLabel} htmlFor="admin-staff-token">
            Staff token
          </label>
          <div className={styles.tokenRow}>
            <input
              id="admin-staff-token"
              className="eu-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              aria-describedby="admin-staff-token-help"
            />
            <button type="submit" className="eu-button">
              Continue
            </button>
          </div>
          <p id="admin-staff-token-help" className={styles.helpText}>
            Sign-in is off on this server, so staff give the token their account was set up with
            (the setting EUNOMIA_AUTH_TOKENS_JSON). It is kept only in this page and goes only to
            this site.
          </p>
        </form>
      ) : null}
      {access.kind === "not-staff" || access.kind === "needs-token" ? (
        <p>
          <a href="/chat">Back to the chat</a>
        </p>
      ) : null}
    </section>
  );
}
