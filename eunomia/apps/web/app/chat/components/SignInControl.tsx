import {
  SESSION_ENDED_MESSAGE,
  SIGN_IN_PROMPT_MESSAGE,
  SIGN_OUT_PATH,
  type SignInView,
} from "../model/sign-in";
import styles from "../page.module.css";

/** The header's sign-in control: a "Sign in" link when signed out, "Signed in as" with the person's name (the id only in a tooltip) and a "Sign out" button when signed in. Nothing when sign-in is off. */
export function SignInControl({ view }: { view: SignInView }) {
  if (view.kind === "off") return null;
  if (view.kind === "signed-in") {
    return (
      <div className={styles.signInControl} data-testid="signed-in">
        {/* The id is the provider's identifier for the person, so it sits in the tooltip, not on the screen. */}
        <span title={`Your sign-in id: ${view.subject}`}>
          {view.name ? (
            <>
              Signed in as <strong>{view.name}</strong>
            </>
          ) : (
            <strong>Signed in</strong>
          )}
        </span>
        {/* A real form, sent to this site: the web server checks it came from this site before signing out. */}
        <form method="post" action={SIGN_OUT_PATH}>
          <button type="submit" className={styles.signInButton}>
            Sign out
          </button>
        </form>
      </div>
    );
  }
  return (
    <div className={styles.signInControl} data-testid="signed-out">
      <a className={styles.signInButton} href={view.href}>
        Sign in
      </a>
    </div>
  );
}

/** Shown above the chat when a call showed the session is over. */
export function SessionEndedNotice({ view }: { view: SignInView }) {
  if (view.kind !== "ended" && !(view.kind === "signed-out" && view.prompted)) return null;
  return (
    <p className={styles.errorText} role="alert" data-testid="session-ended">
      {view.kind === "ended" ? SESSION_ENDED_MESSAGE : SIGN_IN_PROMPT_MESSAGE}{" "}
      <a className={styles.signInLink} href={view.href}>
        Sign in
      </a>
    </p>
  );
}
