import { ROUTES } from "../model/api";
import { reviewQueueErrorMessage, type ReviewQueueView } from "../model/review-queue";
import type { ReadView } from "../model/token-scoped-read";
import { useTokenScopedRead } from "./useTokenScopedRead";

export type DevReviewQueueState = ReadView<ReviewQueueView>;

/**
 * The reviewer queue's data, read each time its panel is opened and again
 * whenever `refresh` changes (after a decision), and shown only for the
 * token that read it (model/token-scoped-read.ts).
 */
export function useDevReviewQueue(
  token: string,
  enabled: boolean,
  refresh: number,
): DevReviewQueueState {
  return useTokenScopedRead<ReviewQueueView>(
    ROUTES.devReviewQueue,
    token,
    enabled,
    reviewQueueErrorMessage,
    "The reviewer queue could not be read.",
    refresh,
  );
}
