import { NextResponse } from "next/server";
import { forwardToApi, safePathId } from "../../../_lib/forward";

/**
 * Same-origin pass-through to `POST /v1/approvals/:approvalId/decision`: a
 * reviewer approves or rejects a request from the reviewer queue (E09, doc
 * 23, section 3, item 5). The API decides who may (`approval.decide`,
 * reviewers only) and checks the body; the id from the address is checked
 * and encoded first. The call goes on only when the person behind it is the
 * reviewer who opened the decision (409 otherwise; issue #231, item 1).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ approvalId: string }> },
): Promise<Response> {
  const id = safePathId((await context.params).approvalId);
  if (!id) return NextResponse.json({ error: "Invalid approval id." }, { status: 400 });
  return forwardToApi(request, {
    upstreamPath: `/v1/approvals/${encodeURIComponent(id)}/decision`,
    label: "Approval decision",
    // Sent only for the reviewer who opened the decision (upstream-auth.ts, `openedByRefusal`).
    requireOpenedBy: true,
  });
}
