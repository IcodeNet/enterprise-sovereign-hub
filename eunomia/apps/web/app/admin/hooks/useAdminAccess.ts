import { useCallback, useEffect, useRef, useState } from "react";
import { authHeaders } from "../../chat/model/api";
import type { SessionInfo } from "../../chat/model/sign-in";
import type { ViewerCheck } from "../../chat/model/review-decision";
import {
  adminAccess,
  readSession,
  SESSION_FAILED,
  STAFF_CHECK_ROUTE,
  tokenToCheck,
  viewerOf,
  type AdminAccess,
  type SessionState,
  type StaffCheck,
} from "../model/admin-access";

export type AdminAccessView = {
  access: AdminAccess;
  /** The session as the web server described it; null while it loads or when the request for it failed. */
  session: SessionInfo | null;
  /** The token the panels read with, once the person is staff; null otherwise. */
  token: string | null;
  /** Who the page acts for (model/admin-access.ts, `viewerOf`), once the person is staff; null otherwise. */
  viewer: string | null;
  /** Asks for the session again, after the request for it failed (the Retry button). */
  retrySession: () => void;
  /**
   * Reads the session again just before a decision is sent, and says who is
   * signed in now, so a decision opened by one person is never sent for
   * another (model/review-decision.ts, `stopBeforeSend`). With sign-in off
   * there is no session to change, so it answers the current viewer.
   */
  checkViewer: () => Promise<ViewerCheck>;
};

/**
 * Reads the session, then asks the staff check (model/admin-access.ts) each
 * time the token to check or the viewer changes, and keeps its answer under
 * the viewer, so another person signing in is checked afresh before any
 * staff panel is drawn for them. Only the answer's status is kept: the body
 * of the check is never stored or shown, so nothing a non-staff caller was
 * refused can reach the screen. A failed session request is kept as such
 * (never read as "sign-in is off") and can be retried.
 */
export function useAdminAccess(typedToken: string): AdminAccessView {
  const [session, setSession] = useState<SessionState>(null);
  const [attempt, setAttempt] = useState(0);
  const [check, setCheck] = useState<StaffCheck | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readSession().then((read) => {
      if (!cancelled) setSession(read);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retrySession = useCallback(() => {
    setSession(null);
    setAttempt((n) => n + 1);
  }, []);

  const known = session === null || session === SESSION_FAILED ? null : session;
  const token = known ? tokenToCheck(known, typedToken) : null;
  const checkedViewer = known ? viewerOf(known, typedToken) : null;

  useEffect(() => {
    if (token === null || checkedViewer === null) return;
    let cancelled = false;
    fetch(STAFF_CHECK_ROUTE, { headers: authHeaders(token), cache: "no-store" })
      .then((response) => {
        if (!cancelled) setCheck({ viewer: checkedViewer, status: response.status });
      })
      .catch(() => {
        if (!cancelled) setCheck({ viewer: checkedViewer, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [token, checkedViewer]);

  const access = adminAccess(session, typedToken, check);
  const staff = access.kind === "staff";
  const viewer = staff ? checkedViewer : null;

  // The latest values, so checkViewer can stay the same function between renders.
  const latest = useRef({ known, typedToken });
  latest.current = { known, typedToken };

  const checkViewer = useCallback(async (): Promise<ViewerCheck> => {
    const { known: current, typedToken: typed } = latest.current;
    if (current && !current.signInEnabled) {
      return { kind: "viewer", viewer: viewerOf(current, typed) };
    }
    const fresh = await readSession();
    if (fresh === SESSION_FAILED) return { kind: "failed" };
    const now = viewerOf(fresh, typed);
    // Someone else signed in, or the person signed out: the page follows the new session.
    if (current === null || now !== viewerOf(current, typed)) setSession(fresh);
    return { kind: "viewer", viewer: now };
  }, []);

  return {
    access,
    session: known,
    token: staff ? token : null,
    viewer,
    retrySession,
    checkViewer,
  };
}
