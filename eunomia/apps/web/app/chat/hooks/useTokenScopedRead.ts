import { useEffect, useState } from "react";
import { runTokenScopedRead, tokenScopedReadDependencies } from "../model/run-token-scoped-read";
import { EMPTY_READ, type ReadState, type ReadView, visibleRead } from "../model/token-scoped-read";

/**
 * Reads `route` with the token each time `enabled` turns on (a panel opened).
 * The data is kept with the token that read it and shown only for that token
 * (model/token-scoped-read.ts); a read still running when the token changes
 * or the panel closes is cancelled, so its answer is never shown, and the
 * panel stops saying "reading…". Changing `refresh` (any number) reads again
 * while the panel stays open, for example after a decision. The effect's body
 * is model/run-token-scoped-read.ts, a plain function tested with a fake `fetch`.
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

  useEffect(
    () => runTokenScopedRead<T>({ route, token, enabled, errorMessage, fallbackError, setState }),
    // errorMessage and fallbackError are fixed for each caller (a module function and a literal).
    tokenScopedReadDependencies({ route, token, enabled, errorMessage, fallbackError, refresh }),
  );

  return visibleRead(state, token, enabled);
}
