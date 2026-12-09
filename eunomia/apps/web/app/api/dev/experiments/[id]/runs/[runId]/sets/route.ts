import { NextResponse } from "next/server";
import { forwardToApi, safePathId } from "../../../../../../_lib/forward";

/**
 * How long this one route waits for the API: 10 minutes. It plays every row of
 * a scored dataset on the server, up to five tries per row, and with a live
 * model each try can take several seconds, so the usual 10-second wait would
 * cut a normal run off. Only this route is given more time.
 */
const PLAY_SET_TIMEOUT_MS = 10 * 60 * 1000;

/** Same-origin pass-through to `/v1/dev/experiments/:id/runs/:runId/sets`: play a scored dataset into a run. */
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
    timeoutMs: PLAY_SET_TIMEOUT_MS,
  });
}
