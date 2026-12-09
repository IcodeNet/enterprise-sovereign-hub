import { NextResponse } from "next/server";
import { forwardToApi, safePathId } from "../../../../../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/experiments/:id/runs/:runId/sets`: start playing a scored dataset into a run. The API answers at once (202) and plays on; read how far it has got from the `progress` route. */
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
    upstreamPath: `/v1/dev/experiments/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/sets`,
    label: "Dev scored set",
  });
}
