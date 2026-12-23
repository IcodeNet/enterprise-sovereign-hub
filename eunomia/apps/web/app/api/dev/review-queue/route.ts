import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/review-queue`: what waits for a reviewer, read only (reviewers only). */
const OPTIONS = { upstreamPath: "/v1/dev/review-queue", label: "Review queue" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
