import { useEffect, useState } from "react";
import { authHeaders, ROUTES } from "../model/api";
import { settingsErrorMessage, type SettingsView } from "../model/settings-panel";

export type DevSettingsState = {
  view: SettingsView | null;
  /** Null while loading or when it loaded; a sentence when it could not be read. */
  error: string | null;
  loading: boolean;
};

/** The Settings panel's data, read each time its panel is opened. */
export function useDevSettings(token: string, enabled: boolean): DevSettingsState {
  const [state, setState] = useState<DevSettingsState>({
    view: null,
    error: null,
    loading: false,
  });

  useEffect(() => {
    if (!enabled || !token) return;
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: null }));
    fetch(ROUTES.devSettings, { headers: authHeaders(token) })
      .then(async (response) => {
        if (!response.ok) throw new Error(settingsErrorMessage(response.status));
        return (await response.json()) as SettingsView;
      })
      .then((view) => {
        if (!cancelled) setState({ view, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setState({
            view: null,
            error: error instanceof Error ? error.message : "The settings could not be read.",
            loading: false,
          });
      });
    return () => {
      cancelled = true;
    };
  }, [token, enabled]);

  return state;
}
