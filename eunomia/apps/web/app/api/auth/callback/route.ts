import { handleCallback } from "../../_lib/oidc";

/** Never cached or pre-rendered: every call depends on the cookies sent with it. */
export const dynamic = "force-dynamic";
/** Needs Node's crypto module, so not the Edge runtime. */
export const runtime = "nodejs";

export const GET = (request: Request): Response | Promise<Response> => handleCallback(request);
