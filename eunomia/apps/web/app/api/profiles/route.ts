import { forwardToApi } from "../_lib/forward";

/** Same-origin pass-through to `/v1/profiles`: the demo customers the profile switcher offers. */
export const GET = (request: Request) =>
  forwardToApi(request, { upstreamPath: "/v1/profiles", label: "Profiles" });
