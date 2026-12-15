import { NextResponse } from "next/server";
import { forwardToApi, safePathId } from "../../../_lib/forward";

/**
 * Same-origin pass-through to `/v1/dev/experiments/:id`: one experiment with
 * its runs compared. The id from the address is checked and encoded first.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const id = safePathId((await context.params).id);
  if (!id) return NextResponse.json({ error: "Invalid experiment id." }, { status: 400 });
  return forwardToApi(request, {
    upstreamPath: `/v1/dev/experiments/${encodeURIComponent(id)}`,
    label: "Dev experiment",
  });
}
