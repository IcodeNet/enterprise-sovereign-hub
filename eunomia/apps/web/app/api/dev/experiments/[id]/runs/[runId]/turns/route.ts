import { NextResponse } from "next/server";
import { forwardToApi, safePathId } from "../../../../../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/experiments/:id/runs/:runId/turns`: attach a played turn to a run. */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; runId: string }> },
): Promise<Response> {
  const params = await context.params;
  const id = safePathId(params.id);
  const runId = safePathId(params.runId);
  if (!id || !runId)
    return NextResponse.json({ error: "Invalid experiment or run id." }, { status: 400 });
  return forwardToApi(request, {
    upstreamPath: `/v1/dev/experiments/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/turns`,
    label: "Dev run turn",
  });
}
