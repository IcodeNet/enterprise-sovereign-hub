/**
 * The state behind a developer-view panel that reads reviewer-only data with
 * the Bearer token in the page (the Settings panel and the "Partners and keys"
 * panel). The page does not remount a panel when the token changes, so the
 * data is kept together with the token that read it, and only ever shown for
 * that same token: after the token is changed or cleared, one reviewer's data
 * is never left on the screen for whoever holds the new token (CodeRabbit on
 * PR #203).
 *
 * Pure functions, so they can be tested without React; the hook that uses
 * them is hooks/useTokenScopedRead.ts.
 */

/** What a panel shows. */
export type ReadView<T> = {
  view: T | null;
  /** Null while loading or when it loaded; a sentence when it could not be read. */
  error: string | null;
  loading: boolean;
};

/** What the hook keeps: the view, plus the token that read it (empty when none). */
export type ReadState<T> = ReadView<T> & { forToken: string };

export const EMPTY_READ: ReadState<never> = {
  forToken: "",
  view: null,
  error: null,
  loading: false,
};

/**
 * A read has started with `token`. The data already there stays on screen
 * only if that same token read it (a panel opened again); otherwise it is
 * dropped at once.
 */
export function startRead<T>(current: ReadState<T>, token: string): ReadState<T> {
  return {
    forToken: token,
    view: current.forToken === token ? current.view : null,
    error: null,
    loading: true,
  };
}

/** The read with `token` answered. */
export function finishRead<T>(token: string, view: T): ReadState<T> {
  return { forToken: token, view, error: null, loading: false };
}

/** The read with `token` failed, with a sentence for the panel. */
export function failRead<T>(token: string, error: string): ReadState<T> {
  return { forToken: token, view: null, error, loading: false };
}

/**
 * The panel was closed, or the token was cleared, while (or after) a read
 * ran. With no token everything is cleared; otherwise only "loading" is
 * turned off, as the cancelled read will never answer. The same object comes
 * back when nothing changes, so React does not render again for nothing.
 */
export function stopRead<T>(current: ReadState<T>, token: string): ReadState<T> {
  if (!token) return current === EMPTY_READ ? current : (EMPTY_READ as ReadState<T>);
  return current.loading ? { ...current, loading: false } : current;
}

/**
 * What the panel may show for the current token: nothing unless the kept data
 * was read with exactly this token, and never "loading" while the panel is
 * closed. Applied on every render, so a changed token hides the old data
 * before any effect has run.
 */
export function visibleRead<T>(state: ReadState<T>, token: string, enabled: boolean): ReadView<T> {
  if (!token || state.forToken !== token) return { view: null, error: null, loading: false };
  return { view: state.view, error: state.error, loading: enabled && state.loading };
}
