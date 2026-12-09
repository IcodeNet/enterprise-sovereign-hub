import { NextResponse } from "next/server";
import { forwardToApi, safePathId } from "../../../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/experiments/:id/runs`: start a run of an experiment. */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const id = safePathId((await context.params).id);
  if (!id) return NextResponse.json({ error: "Invalid experiment id." }, { status: 400 });
  return forwardToApi(request, {
    upstreamPath: `/v1/dev/experiments/${encodeURIComponent(id)}/runs`,
    label: "Dev run",
  });
}
