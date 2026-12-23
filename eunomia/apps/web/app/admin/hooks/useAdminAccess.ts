import { useEffect, useState } from "react";
import { authHeaders } from "../../chat/model/api";
import { parseSessionInfo, SESSION_PATH, type SessionInfo } from "../../chat/model/sign-in";
import {
  adminAccess,
  STAFF_CHECK_ROUTE,
  tokenToCheck,
  type AdminAccess,
  type StaffCheck,
} from "../model/admin-access";

export type AdminAccessView = {
  access: AdminAccess;
  /** The session as the web server described it; null while it loads. */
  session: SessionInfo | null;
  /** The token the panels read with, once the person is staff; null otherwise. */
  token: string | null;
};

/**
 * Reads the session once, then asks the staff check (model/admin-access.ts)
 * each time the token to check changes. Only the answer's status is kept: the
 * body of the check is never stored or shown, so nothing a non-staff caller
 * was refused can reach the screen.
 */
export function useAdminAccess(typedToken: string): AdminAccessView {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [check, setCheck] = useState<StaffCheck | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(SESSION_PATH, { cache: "no-store" })
      .then(async (response) =>
        response.ok ? parseSessionInfo(await response.json()) : parseSessionInfo(null),
      )
      .catch(() => parseSessionInfo(null))
      .then((parsed) => {
        if (!cancelled) setSession(parsed);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const token = session ? tokenToCheck(session, typedToken) : null;

  useEffect(() => {
    if (token === null) return;
    let cancelled = false;
    fetch(STAFF_CHECK_ROUTE, { headers: authHeaders(token), cache: "no-store" })
      .then((response) => {
        if (!cancelled) setCheck({ token, status: response.status });
      })
      .catch(() => {
        if (!cancelled) setCheck({ token, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const access = adminAccess(session, typedToken, check);
  return { access, session, token: access.kind === "staff" ? token : null };
}
