import { ROUTES } from "../model/api";
import { settingsErrorMessage, type SettingsView } from "../model/settings-panel";
import type { ReadView } from "../model/token-scoped-read";
import { useTokenScopedRead } from "./useTokenScopedRead";

export type DevSettingsState = ReadView<SettingsView>;

/**
 * The Settings panel's data, read each time its panel is opened, and shown
 * only for the token that read it (model/token-scoped-read.ts).
 */
export function useDevSettings(token: string, enabled: boolean): DevSettingsState {
  return useTokenScopedRead<SettingsView>(
    ROUTES.devSettings,
    token,
    enabled,
    settingsErrorMessage,
    "The settings could not be read.",
  );
}
