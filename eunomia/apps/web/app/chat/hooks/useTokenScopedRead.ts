import { useEffect, useState } from "react";
import { authHeaders } from "../model/api";
import {
  EMPTY_READ,
  failRead,
  finishRead,
  type ReadState,
  type ReadView,
  startRead,
  stopRead,
  visibleRead,
} from "../model/token-scoped-read";

/**
 * Reads `route` with the token each time `enabled` turns on (a panel opened).
 * The data is kept with the token that read it and shown only for that token
 * (model/token-scoped-read.ts); a read still running when the token changes
 * or the panel closes is cancelled, so its answer is never shown, and the
 * panel stops saying "reading…". Changing `refresh` (any number) reads again
 * while the panel stays open, for example after a decision.
 */
export function useTokenScopedRead<T>(
  route: string,
  token: string,
  enabled: boolean,
  errorMessage: (status: number) => string,
  fallbackError: string,
  refresh = 0,
): ReadView<T> {
  const [state, setState] = useState<ReadState<T>>(EMPTY_READ);

  useEffect(() => {
    if (!enabled || !token) {
      setState((current) => stopRead(current, token));
      return;
    }
    let cancelled = false;
    setState((current) => startRead(current, token));
    fetch(route, { headers: authHeaders(token) })
      .then(async (response) => {
        if (!response.ok) throw new Error(errorMessage(response.status));
        return (await response.json()) as T;
      })
      .then((view) => {
        if (!cancelled) setState(finishRead(token, view));
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setState(failRead<T>(token, error instanceof Error ? error.message : fallbackError));
      });
    return () => {
      cancelled = true;
    };
    // errorMessage and fallbackError are fixed for each caller (a module function and a literal).
  }, [route, token, enabled, errorMessage, fallbackError, refresh]);

  return visibleRead(state, token, enabled);
}
