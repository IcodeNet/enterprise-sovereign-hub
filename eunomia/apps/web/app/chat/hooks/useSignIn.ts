import { useEffect, useState } from "react";
import {
  SESSION_PATH,
  isSessionEndedAnswer,
  parseSessionInfo,
  signInView,
  type SignInView,
} from "../model/sign-in";

/** True for a call to this site's own `/api/` routes, apart from `/api/auth/`. */
function isOwnApiCall(input: Parameters<typeof fetch>[0]): boolean {
  try {
    const raw = input instanceof Request ? input.url : String(input);
    const url = new URL(raw, window.location.href);
    return (
      url.origin === window.location.origin &&
      url.pathname.startsWith("/api/") &&
      !url.pathname.startsWith("/api/auth/")
    );
  } catch {
    return false;
  }
}

/**
 * Whether sign-in is on, who is signed in, and whether a call has shown the
 * session is over. Sign-in off gives `{ kind: "off" }` and changes nothing.
 *
 * Roughly two dozen calls on this page can come back "not signed in", so
 * instead of changing each one, this wraps `fetch` while the page is open (and
 * puts it back afterwards) and watches answers from this site's own `/api/`
 * routes, other than the sign-in routes themselves. It only reads a copy of an
 * answer; callers see exactly what they saw before. Calls to other sites are
 * never looked at.
 */
export function useSignIn(): SignInView {
  const [info, setInfo] = useState<ReturnType<typeof parseSessionInfo> | null>(null);
  const [ended, setEnded] = useState(false);
  const [path, setPath] = useState("/chat");

  useEffect(() => {
    setPath(`${window.location.pathname}${window.location.search}`);
    let cancelled = false;
    fetch(SESSION_PATH, { cache: "no-store" })
      .then(async (response) => (response.ok ? parseSessionInfo(await response.json()) : null))
      .then((parsed) => {
        if (!cancelled) setInfo(parsed);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const enabled = info?.signInEnabled === true;
  useEffect(() => {
    if (!enabled) return;
    const original = window.fetch;
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const response = await original(...args);
      if (response.status === 401 && isOwnApiCall(args[0])) {
        void response
          .clone()
          .json()
          .then((body) => {
            if (isSessionEndedAnswer(response.status, body)) setEnded(true);
          })
          .catch(() => undefined);
      }
      return response;
    };
    return () => {
      window.fetch = original;
    };
  }, [enabled]);

  return signInView(info, ended, path);
}
