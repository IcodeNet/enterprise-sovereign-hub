import { ROUTES } from "../model/api";
import { partnersErrorMessage, type PartnersView } from "../model/partners-panel";
import type { ReadView } from "../model/token-scoped-read";
import { useTokenScopedRead } from "./useTokenScopedRead";

export type DevPartnersState = ReadView<PartnersView>;

/**
 * The partner and key list's data, read each time its panel is opened, and
 * shown only for the token that read it (model/token-scoped-read.ts).
 */
export function useDevPartners(token: string, enabled: boolean): DevPartnersState {
  return useTokenScopedRead<PartnersView>(
    ROUTES.devPartners,
    token,
    enabled,
    partnersErrorMessage,
    "The partner list could not be read.",
  );
}
