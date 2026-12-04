import { useCallback, useEffect, useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import type { GoalInput, GoalRecord } from "../model/goal";

export type GoalState = {
  /** Undefined while loading, null when the customer has no goal. */
  goal: GoalRecord | null | undefined;
  saving: boolean;
  error: string | null;
  save: (input: GoalInput) => Promise<boolean>;
  withdraw: () => Promise<boolean>;
};

const SAVE_FAILED = "Your goal could not be saved. Please try again.";
const REMOVE_FAILED = "Your goal could not be removed. Please try again.";

/**
 * The signed-in customer's goal, read from and written to the API. It is
 * read again when the token changes, so switching customer never shows the
 * previous customer's goal.
 */
/** `enabled` false: the domain has no goals (a council), so nothing is read. */
export function useGoal(token: string, enabled = true): GoalState {
  const [goal, setGoal] = useState<GoalRecord | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setGoal(undefined);
    setError(null);
    if (!token || !enabled) return;
    fetch(apiUrl(ROUTES.goal), { headers: authHeaders(token) })
      .then(async (response) =>
        response.ok ? ((await response.json()) as { goal: GoalRecord | null }) : null,
      )
      .then((body) => {
        // A failed read shows no goal rather than a stale one; the card can still set one.
        if (!cancelled) setGoal(body?.goal ?? null);
      })
      .catch(() => {
        if (!cancelled) setGoal(null);
      });
    return () => {
      cancelled = true;
    };
  }, [token, enabled]);

  const save = useCallback(
    async (input: GoalInput) => {
      setSaving(true);
      setError(null);
      try {
        const response = await fetch(apiUrl(ROUTES.goal), {
          method: "PUT",
          headers: authHeaders(token, { "content-type": "application/json" }),
          body: JSON.stringify(input),
        });
        if (!response.ok) {
          setError(SAVE_FAILED);
          return false;
        }
        setGoal(((await response.json()) as { goal: GoalRecord }).goal);
        return true;
      } catch {
        setError(SAVE_FAILED);
        return false;
      } finally {
        setSaving(false);
      }
    },
    [token],
  );

  const withdraw = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(apiUrl(ROUTES.goal), {
        method: "DELETE",
        headers: authHeaders(token),
      });
      if (!response.ok) {
        setError(REMOVE_FAILED);
        return false;
      }
      setGoal(null);
      return true;
    } catch {
      setError(REMOVE_FAILED);
      return false;
    } finally {
      setSaving(false);
    }
  }, [token]);

  return { goal, saving, error, save, withdraw };
}
