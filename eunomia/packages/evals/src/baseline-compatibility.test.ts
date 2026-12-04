import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBaselineCompatibilityConfigFromEnv,
  evaluateBaselineCompatibility,
  type BaselineCompatibilityManifest,
} from "./baseline-compatibility.js";

function baselineManifest(): BaselineCompatibilityManifest {
  return {
    baselineVersion: "baseline/v1",
    datasetVersion: "baseline-v1",
    rubricVersion: "gate-policy-v1",
    judgePolicyVersion: "deterministic-assertions-v1",
    gatePolicy: {
      minPassRate: 1,
      maxHighRiskFailures: 0,
      minFamilyPassRate: 1,
      minReviewerCalibrationAgreementRate: 0.8,
      minReviewerCalibrationDecisions: 3,
    },
  };
}

test("buildBaselineCompatibilityConfigFromEnv parses strict config", () => {
  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "enforce",
    EUNOMIA_REQUIRE_VERIFIED_MAIN_BASELINE: "true",
    EUNOMIA_VERIFIED_MAIN_BASELINE_VERSION: "baseline/v1",
    EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON: JSON.stringify(baselineManifest()),
  });

  assert.equal(config.mode, "enforce");
  assert.equal(config.requireVerifiedMainBaseline, true);
  assert.equal(config.verifiedMainBaselineVersion, "baseline/v1");
  assert.equal(config.warnings.length, 0);
  assert.ok(config.baselineManifest);
});

test("buildBaselineCompatibilityConfigFromEnv warns and falls back on invalid mode", () => {
  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "invalid",
  });

  assert.equal(config.mode, "warn");
  assert.equal(config.warnings.length, 1);
  assert.equal(config.warnings[0]?.envVar, "EUNOMIA_BASELINE_COMPAT_MODE");
});

test("evaluateBaselineCompatibility passes when manifests match", () => {
  const currentManifest = baselineManifest();
  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "enforce",
    EUNOMIA_REQUIRE_VERIFIED_MAIN_BASELINE: "true",
    EUNOMIA_VERIFIED_MAIN_BASELINE_VERSION: "baseline/v1",
    EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON: JSON.stringify(baselineManifest()),
  });

  const result = evaluateBaselineCompatibility({ currentManifest, config });
  assert.equal(result.passed, true);
  assert.equal(result.failures.length, 0);
  assert.equal(result.mismatches.length, 0);
});

test("a baseline recorded before the rename (jeves-baseline/v1) still matches baseline/v1", () => {
  const currentManifest = baselineManifest();
  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "enforce",
    EUNOMIA_REQUIRE_VERIFIED_MAIN_BASELINE: "true",
    EUNOMIA_VERIFIED_MAIN_BASELINE_VERSION: "jeves-baseline/v1",
    EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON: JSON.stringify({
      ...baselineManifest(),
      baselineVersion: "jeves-baseline/v1",
    }),
  });

  const result = evaluateBaselineCompatibility({ currentManifest, config });
  assert.equal(result.passed, true);
  assert.deepEqual(result.mismatches, []);
});

test("evaluateBaselineCompatibility fails when verified main baseline mismatches", () => {
  const currentManifest = baselineManifest();
  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_REQUIRE_VERIFIED_MAIN_BASELINE: "1",
    EUNOMIA_VERIFIED_MAIN_BASELINE_VERSION: "baseline/v2",
  });

  const result = evaluateBaselineCompatibility({ currentManifest, config });
  assert.equal(result.passed, false);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0] ?? "", /does not match verified main baseline/);
});

test("evaluateBaselineCompatibility warns on mismatch in warn mode", () => {
  const currentManifest = baselineManifest();
  const drifted = baselineManifest();
  drifted.datasetVersion = "baseline-v2";

  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "warn",
    EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON: JSON.stringify(drifted),
  });

  const result = evaluateBaselineCompatibility({ currentManifest, config });
  assert.equal(result.passed, true);
  assert.equal(result.mismatches.length, 1);
  assert.equal(result.failures.length, 0);
  assert.equal(result.warnings.length, 1);
});

test("evaluateBaselineCompatibility fails on mismatch in enforce mode", () => {
  const currentManifest = baselineManifest();
  const drifted = baselineManifest();
  drifted.gatePolicy.minReviewerCalibrationDecisions = 4;

  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "enforce",
    EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON: JSON.stringify(drifted),
  });

  const result = evaluateBaselineCompatibility({ currentManifest, config });
  assert.equal(result.passed, false);
  assert.equal(result.mismatches.length, 1);
  assert.equal(result.failures.length, 1);
});

test("evaluateBaselineCompatibility fails in enforce mode when manifest is missing", () => {
  const currentManifest = baselineManifest();
  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "enforce",
  });

  const result = evaluateBaselineCompatibility({ currentManifest, config });
  assert.equal(result.passed, false);
  assert.match(result.failures.join("\n"), /requires EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON/);
});

test("evaluateBaselineCompatibility fails in enforce mode when manifest is empty", () => {
  const currentManifest = baselineManifest();
  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "enforce",
    EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON: "   ",
  });

  const result = evaluateBaselineCompatibility({ currentManifest, config });
  assert.equal(result.passed, false);
  assert.match(result.failures.join("\n"), /requires EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON/);
});

test("evaluateBaselineCompatibility fails in enforce mode when manifest JSON is invalid", () => {
  const currentManifest = baselineManifest();
  const config = buildBaselineCompatibilityConfigFromEnv({
    EUNOMIA_BASELINE_COMPAT_MODE: "enforce",
    EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON: "{not-json}",
  });

  const result = evaluateBaselineCompatibility({ currentManifest, config });
  assert.equal(result.passed, false);
  assert.match(result.failures.join("\n"), /requires EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON/);
});
