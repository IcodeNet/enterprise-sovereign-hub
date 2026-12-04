import { useEffect, useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import type { OnlineModelOption } from "../model/model-mode";

/** Which live models the API can actually reach. Empty until loaded, or when no keys are set. */
export function useOnlineModels(token: string): OnlineModelOption[] {
  const [models, setModels] = useState<OnlineModelOption[]>([]);

  useEffect(() => {
    let cancelled = false;
    setModels([]);
    if (!token) return;

    fetch(apiUrl(ROUTES.models), { headers: authHeaders(token) })
      .then(async (response) =>
        response.ok ? ((await response.json()) as { models?: OnlineModelOption[] }) : null,
      )
      .then((body) => {
        if (!cancelled) setModels(body?.models ?? []);
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  return models;
}
