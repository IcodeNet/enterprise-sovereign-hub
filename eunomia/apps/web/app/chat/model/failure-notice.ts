/**
 * What a failed turn tells the customer. The API's error catalogue sends the
 * customer wording as `reply` and says whether trying again can help; older
 * error bodies carry only `error`. Either way the customer sees plain words,
 * and a retry is offered only when the API said it can help.
 */
export function failureNotice(
  status: number,
  body: { reply?: string | null; error?: string; errorClass?: string; retryable?: boolean },
): { message: string; retryable: boolean } {
  return {
    message: body.reply ?? body.error ?? `Request failed (${status})`,
    retryable: body.retryable === true,
  };
}
