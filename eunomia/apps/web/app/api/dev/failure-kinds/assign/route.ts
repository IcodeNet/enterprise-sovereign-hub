import { forwardToApi } from "../../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/failure-kinds/assign`: put a note in a failure kind, or take it out. */
const OPTIONS = {
  upstreamPath: "/v1/dev/failure-kinds/assign",
  label: "Dev failure kind assignment",
};
export const POST = (request: Request) => forwardToApi(request, OPTIONS);
