import { forwardToApi } from "../_lib/forward";

/**
 * Same-origin pass-through to `/v1/installation` (branding and settings). The
 * API serves it without sign-in, so no Authorization header is needed; one is
 * passed on if the browser sends it, which is harmless.
 */
export const GET = (request: Request) =>
  forwardToApi(request, { upstreamPath: "/v1/installation", label: "Installation" });
