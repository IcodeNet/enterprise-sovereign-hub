/**
 * For tests: an error reply's body without its trace id. Every public error
 * reply has its own random details.trace_id (issue #185), so two refusals that
 * must look the same to a caller (another partner's id and an id never used)
 * are compared on everything else. The id is checked to be there first.
 */
import assert from "node:assert/strict";

export function withoutTraceId(response: { json(): unknown }) {
  const body = response.json() as { details: Record<string, unknown> };
  assert.match(String(body.details["trace_id"]), /^[0-9a-f-]{36}$/, "the reply has a trace id");
  const { trace_id: _traceId, ...details } = body.details;
  return { ...body, details };
}
