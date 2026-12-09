import { DEV_BODY_BYTES, forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/experiments`: list the experiments (GET) or start one (POST). */
// The larger developer-tool body cap: an experiment's "testing" note can be 2,000 characters.
const OPTIONS = {
  upstreamPath: "/v1/dev/experiments",
  label: "Dev experiments",
  maxBodyBytes: DEV_BODY_BYTES,
};

export const GET = (request: Request) => forwardToApi(request, OPTIONS);
export const POST = (request: Request) => forwardToApi(request, OPTIONS);
