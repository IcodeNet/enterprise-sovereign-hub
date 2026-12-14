import { useEffect, useState } from "react";
import { authHeaders, ROUTES } from "../model/api";
import { policyErrorMessage, type PolicyStudioView } from "../model/policy-studio";

export type DevPolicyState = {
  view: PolicyStudioView | null;
  /** Null while loading or when it loaded; a sentence when it could not be read. */
  error: string | null;
  loading: boolean;
};

/** The Policy Studio's data, read each time its panel is opened. */
export function useDevPolicy(token: string, enabled: boolean): DevPolicyState {
  const [state, setState] = useState<DevPolicyState>({ view: null, error: null, loading: false });

  useEffect(() => {
    if (!enabled || !token) return;
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: null }));
    fetch(ROUTES.devPolicy, { headers: authHeaders(token) })
      .then(async (response) => {
        if (!response.ok) throw new Error(policyErrorMessage(response.status));
        return (await response.json()) as PolicyStudioView;
      })
      .then((view) => {
        if (!cancelled) setState({ view, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setState({
            view: null,
            error: error instanceof Error ? error.message : "Today's rules could not be read.",
            loading: false,
          });
      });
    return () => {
      cancelled = true;
    };
  }, [token, enabled]);

  return state;
}
