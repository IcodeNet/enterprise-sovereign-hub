/**
 * The body of the effect in hooks/useTokenScopedRead.ts, as a plain function
 * so it can be tested with a fake `fetch` and no React
 * (run-token-scoped-read.test.ts). It updates the panel's state with the pure
 * rules in model/token-scoped-read.ts and gives back the effect's clean-up:
 * once that has been called (the token changed or the panel closed), the
 * read's answer or error is never applied.
 */
import { authHeaders } from "./api";
import { failRead, finishRead, type ReadState, startRead, stopRead } from "./token-scoped-read";

/** What the effect passes in; `setState` is React's state setter, or a fake in tests. */
export type TokenScopedReadInput<T> = {
  route: string;
  token: string;
  enabled: boolean;
  errorMessage: (status: number) => string;
  fallbackError: string;
  setState: (update: (current: ReadState<T>) => ReadState<T>) => void;
  fetch?: typeof globalThis.fetch;
};

/** Starts the read (or stops it when the panel is closed or there is no token). */
export function runTokenScopedRead<T>({
  route,
  token,
  enabled,
  errorMessage,
  fallbackError,
  setState,
  fetch = globalThis.fetch,
}: TokenScopedReadInput<T>): (() => void) | undefined {
  if (!enabled || !token) {
    setState((current) => stopRead(current, token));
    return undefined;
  }
  let cancelled = false;
  setState((current) => startRead(current, token));
  fetch(route, { headers: authHeaders(token) })
    .then(async (response) => {
      if (!response.ok) throw new Error(errorMessage(response.status));
      return (await response.json()) as T;
    })
    .then((view) => {
      if (!cancelled) setState(() => finishRead(token, view));
    })
    .catch((error: unknown) => {
      if (!cancelled)
        setState(() => failRead<T>(token, error instanceof Error ? error.message : fallbackError));
    });
  return () => {
    cancelled = true;
  };
}

/**
 * The effect's dependency list: the read runs again whenever one of these
 * changes. `refresh` is any number the caller bumps to read again while the
 * panel stays open (the reviewer queue does after each decision); leaving it
 * out would keep a decided entry on the screen. Tested in
 * run-token-scoped-read.test.ts.
 */
export function tokenScopedReadDependencies(input: {
  route: string;
  token: string;
  enabled: boolean;
  errorMessage: (status: number) => string;
  fallbackError: string;
  refresh: number;
}): readonly unknown[] {
  const { route, token, enabled, errorMessage, fallbackError, refresh } = input;
  return [route, token, enabled, errorMessage, fallbackError, refresh];
}
