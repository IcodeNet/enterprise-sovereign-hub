import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Owns the bearer token. The text box edits `tokenInput`; the token the rest of
 * the page uses (`token`) only changes when the user commits it (blur, Enter, or
 * send). That stops the stream reconnecting on every keystroke.
 *
 * `tokenRef` always holds the latest committed token. Async work compares
 * against it so a reply that arrives after the user switched customers is
 * dropped instead of leaking into the new customer's view.
 */
export function useAuthToken(initialToken: string) {
  const [token, setToken] = useState(initialToken);
  const [tokenInput, setTokenInput] = useState(initialToken);
  const tokenRef = useRef(initialToken.trim());

  useEffect(() => {
    tokenRef.current = token.trim();
  }, [token]);

  /** Applies the text box value as the active token and returns it. */
  const commitToken = useCallback((): string => {
    const next = tokenInput.trim();
    if (next !== tokenInput) setTokenInput(next);
    if (next !== token) setToken(next);
    tokenRef.current = next;
    return next;
  }, [tokenInput, token]);

  const selectToken = useCallback((value: string): void => {
    const next = value.trim();
    setTokenInput(next);
    setToken(next);
    tokenRef.current = next;
  }, []);

  return { token: token.trim(), tokenInput, setTokenInput, tokenRef, commitToken, selectToken };
}
