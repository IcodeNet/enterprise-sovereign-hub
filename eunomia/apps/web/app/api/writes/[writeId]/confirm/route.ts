import { NextResponse } from "next/server";
import { forwardToApi, safePathId } from "../../../_lib/forward";

/**
 * Same-origin pass-through to `/v1/writes/:writeId/confirm`: the customer
 * pressing Confirm on a write request. The id in the address is checked and
 * encoded before it goes into the API path.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ writeId: string }> },
): Promise<Response> {
  const writeId = safePathId((await context.params).writeId);
  if (!writeId) {
    return NextResponse.json({ error: "Invalid write id." }, { status: 400 });
  }
  return forwardToApi(request, {
    upstreamPath: `/v1/writes/${encodeURIComponent(writeId)}/confirm`,
    label: "Write confirmation",
  });
}
