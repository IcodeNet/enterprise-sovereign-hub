import { useEffect, useState } from "react";
import { authHeaders, ROUTES } from "../model/api";
import { partnersErrorMessage, type PartnersView } from "../model/partners-panel";

export type DevPartnersState = {
  view: PartnersView | null;
  /** Null while loading or when it loaded; a sentence when it could not be read. */
  error: string | null;
  loading: boolean;
};

/** The partner and key list's data, read each time its panel is opened. */
export function useDevPartners(token: string, enabled: boolean): DevPartnersState {
  const [state, setState] = useState<DevPartnersState>({
    view: null,
    error: null,
    loading: false,
  });

  useEffect(() => {
    if (!enabled || !token) return;
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: null }));
    fetch(ROUTES.devPartners, { headers: authHeaders(token) })
      .then(async (response) => {
        if (!response.ok) throw new Error(partnersErrorMessage(response.status));
        return (await response.json()) as PartnersView;
      })
      .then((view) => {
        if (!cancelled) setState({ view, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setState({
            view: null,
            error: error instanceof Error ? error.message : "The partner list could not be read.",
            loading: false,
          });
      });
    return () => {
      cancelled = true;
    };
  }, [token, enabled]);

  return state;
}
