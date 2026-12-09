import { useEffect, useState } from "react";
import {
  SESSION_PATH,
  isSessionEndedAnswer,
  parseSessionInfo,
  signInView,
  type SignInView,
} from "../model/sign-in";

/**
 * Whether sign-in is on, who is signed in, and whether a call has shown the
 * session is over. Sign-in off gives `{ kind: "off" }` and changes nothing.
 *
 * Roughly two dozen calls on this page can come back "not signed in", so
 * instead of changing each one, this watches every call to this site's own
 * `/api/` routes (by wrapping `fetch` while the page is open, and putting it
 * back afterwards) and notes the first such answer. It only reads a copy of the
 * answer; callers see exactly what they saw before.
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
      if (response.status === 401) {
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
