import { useEffect, useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import type { QuestionSetView } from "../model/scenario-player";

export type QuestionLibrary = {
  sets: QuestionSetView[];
  placeholders: Record<string, string>;
  /** Null while loading or when it loaded; a sentence when it could not be read. */
  error: string | null;
  loading: boolean;
};

/** The Scenario Player's questions; read only when the developer opens the player. */
export function useQuestionLibrary(token: string, enabled: boolean): QuestionLibrary {
  const [library, setLibrary] = useState<QuestionLibrary>({
    sets: [],
    placeholders: {},
    error: null,
    loading: false,
  });

  useEffect(() => {
    if (!enabled || !token) return;
    let cancelled = false;
    setLibrary((current) => ({ ...current, loading: true, error: null }));
    fetch(apiUrl(ROUTES.devQuestions), { headers: authHeaders(token) })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(`The question library could not be read (HTTP ${response.status}).`);
        return (await response.json()) as {
          sets: QuestionSetView[];
          placeholders: Record<string, string>;
        };
      })
      .then((body) => {
        if (!cancelled)
          setLibrary({
            sets: body.sets,
            placeholders: body.placeholders,
            error: null,
            loading: false,
          });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLibrary({
            sets: [],
            placeholders: {},
            error:
              error instanceof Error ? error.message : "The question library could not be read.",
            loading: false,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, enabled]);

  return library;
}
