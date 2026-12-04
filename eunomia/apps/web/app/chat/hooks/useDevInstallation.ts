import { useEffect, useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import type { InstallationPanelView } from "../model/installation-panel";

export type DevInstallationState = {
  view: InstallationPanelView | null;
  /** Null while loading or when it loaded; a sentence when it could not be read. */
  error: string | null;
  loading: boolean;
};

/** The installation panel's data, read each time the panel is opened. */
export function useDevInstallation(token: string, enabled: boolean): DevInstallationState {
  const [state, setState] = useState<DevInstallationState>({
    view: null,
    error: null,
    loading: false,
  });

  useEffect(() => {
    if (!enabled || !token) return;
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: null }));
    fetch(apiUrl(ROUTES.devInstallation), { headers: authHeaders(token) })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(`The installation could not be read (HTTP ${response.status}).`);
        return (await response.json()) as InstallationPanelView;
      })
      .then((view) => {
        if (!cancelled) setState({ view, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setState({
            view: null,
            error: error instanceof Error ? error.message : "The installation could not be read.",
            loading: false,
          });
      });
    return () => {
      cancelled = true;
    };
  }, [token, enabled]);

  return state;
}
