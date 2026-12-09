import { forwardToApi } from "../_lib/forward";

/** Same-origin pass-through to `/v1/models`: which live models the API has keys for. */
export const GET = (request: Request) =>
  forwardToApi(request, { upstreamPath: "/v1/models", label: "Models" });
