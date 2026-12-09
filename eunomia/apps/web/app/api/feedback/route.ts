import { forwardToApi } from "../_lib/forward";

/** Same-origin pass-through to `/v1/feedback`: a thumbs up or down on a reply. */
export const POST = (request: Request) =>
  forwardToApi(request, { upstreamPath: "/v1/feedback", label: "Feedback" });
