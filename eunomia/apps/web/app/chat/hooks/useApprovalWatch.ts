import { useEffect, useRef } from "react";
import { APPROVAL_POLL_MS, authHeaders, ROUTES } from "../model/api";
import { approvalSettled, type ApprovalView } from "../model/approval-outcome";

/**
 * While an approval is pending (or approved and still running), checks it now and then, and at once whenever
 * `decisionNudge` changes (a reviewer decision arrived on the live stream), so
 * the outcome shows within moments rather than at the next poll. Calls `onResolved` when
 * it is no longer pending (with the record, so the chat can show the outcome),
 * or when the server says we cannot see it (404, no record; the API now answers 404 for
 * another customer's record too, and 403 is kept only as a safe fallback).
 * Network errors are ignored: this is a best-effort nudge, not a source of truth.
 */
export function useApprovalWatch(
  token: string,
  approvalId: string | null,
  onResolved: (approvalId: string, record: ApprovalView | null) => void,
  decisionNudge: string | null = null,
) {
  const onResolvedRef = useRef(onResolved);
  useEffect(() => {
    onResolvedRef.current = onResolved;
  }, [onResolved]);

  useEffect(() => {
    if (!token || !approvalId) return;

    let cancelled = false;

    const check = async () => {
      try {
        const response = await fetch(ROUTES.approval(approvalId), {
          headers: authHeaders(token),
        });

        if (!response.ok) {
          if (cancelled) return;
          if (response.status === 403 || response.status === 404) {
            onResolvedRef.current(approvalId, null);
          }
          return;
        }

        const body = (await response.json()) as ApprovalView;
        if (cancelled) return;
        // Approved but not yet run is still in progress: keep watching for the outcome.
        if (approvalSettled(body.status)) {
          onResolvedRef.current(approvalId, body);
        }
      } catch {
        // best effort only
      }
    };

    void check();
    const timer = setInterval(() => void check(), APPROVAL_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // decisionNudge is a trigger only: a new value re-runs the effect, which checks at once.
  }, [token, approvalId, decisionNudge]);
}
