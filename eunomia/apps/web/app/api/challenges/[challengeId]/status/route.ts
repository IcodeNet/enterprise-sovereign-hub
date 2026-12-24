import { NextResponse } from "next/server";
import { forwardToApi, safePathId } from "../../../_lib/forward";

/**
 * Same-origin pass-through to `PATCH /v1/challenges/:challengeId/status`: a
 * reviewer moves a challenge to "in review" or "closed" from the reviewer
 * queue (E09, doc 23, section 3, item 5). The API decides who may
 * (`challenge.setStatus`, reviewers only) and checks the body; the id from
 * the address is checked and encoded first. The call goes on only when the
 * person behind it is the reviewer who opened the decision (409 otherwise;
 * issue #231, item 1).
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ challengeId: string }> },
): Promise<Response> {
  const id = safePathId((await context.params).challengeId);
  if (!id) return NextResponse.json({ error: "Invalid challenge id." }, { status: 400 });
  return forwardToApi(request, {
    upstreamPath: `/v1/challenges/${encodeURIComponent(id)}/status`,
    label: "Challenge status",
    // Sent only for the reviewer who opened the decision (upstream-auth.ts, `openedByRefusal`).
    requireOpenedBy: true,
  });
}
