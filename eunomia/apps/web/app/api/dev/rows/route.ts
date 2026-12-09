import { DEV_BODY_BYTES, forwardToApi } from "../../_lib/forward";

/**
 * Same-origin pass-through to `/v1/dev/rows`: list the installation's draft
 * eval rows (GET) or add one from a played turn (POST). A row can hold ten
 * passages and a 2,000-character note, so it gets the larger body limit.
 */
const OPTIONS = { upstreamPath: "/v1/dev/rows", label: "Dev rows", maxBodyBytes: DEV_BODY_BYTES };

export const GET = (request: Request) => forwardToApi(request, OPTIONS);
export const POST = (request: Request) => forwardToApi(request, OPTIONS);
