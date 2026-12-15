import { forwardToApi } from "../_lib/forward";

/**
 * Same-origin pass-through to `/v1/installation` (branding and settings). The
 * API serves it without sign-in, so it still works before anyone has signed in
 * (the sign-in page needs the branding): with web sign-in on and no session, the
 * call goes to the API without a token.
 */
export const GET = (request: Request) =>
  forwardToApi(request, {
    upstreamPath: "/v1/installation",
    label: "Installation",
    allowAnonymous: true,
  });
