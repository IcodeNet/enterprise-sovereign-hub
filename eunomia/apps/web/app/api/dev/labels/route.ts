import { DEV_BODY_BYTES, forwardToApi } from "../../_lib/forward";

/**
 * Same-origin pass-through to `/v1/dev/labels`: a person's verdict on a played
 * turn. The note can be 2,000 characters, so it gets the larger body limit.
 */
export const POST = (request: Request) =>
  forwardToApi(request, {
    upstreamPath: "/v1/dev/labels",
    label: "Dev label",
    maxBodyBytes: DEV_BODY_BYTES,
  });
