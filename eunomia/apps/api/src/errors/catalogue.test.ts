import assert from "node:assert/strict";
import test from "node:test";
import { POLICY_AUDIT_OUTCOMES } from "../policy-audit/strict-policy.js";
import {
  ERROR_CATALOGUE,
  ERROR_CLASSES,
  errorReplyBody,
  TurnError,
  type ErrorClass,
  type ErrorClassSpec,
} from "./catalogue.js";

test("every error class from the design review has exactly one entry", () => {
  assert.deepEqual(Object.keys(ERROR_CATALOGUE).sort(), [...ERROR_CLASSES].sort());
  assert.equal(ERROR_CLASSES.length, 15);
});

test("every class decides status, retry and wording; only model fallbacks stay silent", () => {
  for (const errorClass of ERROR_CLASSES) {
    const spec = ERROR_CATALOGUE[errorClass];
    assert.ok(spec.httpStatus >= 200 && spec.httpStatus < 600, errorClass);
    const silent = errorClass === "model_unavailable" || errorClass === "model_quota_exhausted";
    assert.equal(spec.customerMessage === null, silent, `${errorClass} wording`);
    if (spec.auditOutcome !== null) assert.ok(POLICY_AUDIT_OUTCOMES.includes(spec.auditOutcome));
  }
});

test("control-plane failures never answer 200, and internal never leaks its cause", () => {
  for (const errorClass of [
    "auth_unavailable",
    "audit_unavailable",
    "maintenance",
    "overloaded",
  ] as const) {
    assert.equal(ERROR_CATALOGUE[errorClass].httpStatus, 503, errorClass);
  }
  const body = errorReplyBody(new TurnError("internal", "db password wrong at line 42"), "trace-1");
  assert.equal(body.errorClass, "internal");
  assert.equal(body.retryable, true);
  assert.doesNotMatch(JSON.stringify(body), /password|line 42/);
  assert.equal(body.traceId, "trace-1");
});

// A new class without a catalogue entry must not compile.
// @ts-expect-error "unknown_class" is not an ErrorClass
const notAClass: ErrorClass = "unknown_class";
void notAClass;
// @ts-expect-error a catalogue missing a class does not satisfy the full map
const incomplete: Record<ErrorClass, ErrorClassSpec> = { internal: ERROR_CATALOGUE.internal };
void incomplete;

test("a reply names this installation, in its own words, with nothing left to fill in", () => {
  const before = process.env.EUNOMIA_INSTALLATION;
  process.env.EUNOMIA_INSTALLATION = "brookfield";
  try {
    const filtered = errorReplyBody(new TurnError("content_filtered", "x"), "t").reply ?? "";
    assert.match(filtered, /council tax/);
    assert.doesNotMatch(filtered, /savings|balance|FSCS/);
    for (const errorClass of ERROR_CLASSES) {
      const reply = errorReplyBody(new TurnError(errorClass, "x"), "t").reply;
      assert.doesNotMatch(reply ?? "", /\{/, errorClass);
    }
  } finally {
    if (before === undefined) delete process.env.EUNOMIA_INSTALLATION;
    else process.env.EUNOMIA_INSTALLATION = before;
  }
});
