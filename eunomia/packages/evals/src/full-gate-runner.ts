import { failIfTrue, writeEvalCliJson } from "./cli-runtime.js";
import { buildEvalRunConfigFromEnv } from "./eval-run-config.js";
import { runEvalCliModule } from "./eval-cli-module-runner.js";
import { validateEvalDashboardsArtifactParity } from "./full-gate-artifact-parity.js";
import {
  buildReleaseDecision,
  evaluateFullGateStatus,
  fullGateModuleSpecs,
} from "./full-gate-decision.js";
import { appendReleaseDecisionLog, buildReleaseDecisionLogRecord } from "./release-decision-log.js";

const runConfig = buildEvalRunConfigFromEnv(process.env);
if (runConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${runConfig.warnings.length} eval run env override(s) were invalid or deprecated and fallback values were used`,
  );
}

const runByKey = {
  preflight: await runEvalCliModule(
    fullGateModuleSpecs[0].modulePath,
    fullGateModuleSpecs[0].args ?? [],
  ),
  offline: await runEvalCliModule(
    fullGateModuleSpecs[1].modulePath,
    fullGateModuleSpecs[1].args ?? [],
  ),
  reviewQueueRouting: await runEvalCliModule(
    fullGateModuleSpecs[2].modulePath,
    fullGateModuleSpecs[2].args ?? [],
  ),
  online: await runEvalCliModule(
    fullGateModuleSpecs[3].modulePath,
    fullGateModuleSpecs[3].args ?? [],
  ),
  onlineEventsHygiene: await runEvalCliModule(
    fullGateModuleSpecs[4].modulePath,
    fullGateModuleSpecs[4].args ?? [],
  ),
};

const artifactParity = await validateEvalDashboardsArtifactParity(runByKey.offline.payload);
if (!artifactParity.passed) {
  console.warn(`[eunomia-evals] ${artifactParity.reason}`);
  runByKey.offline.exitCode = 1;
}

runByKey.offline.payload = {
  ...runByKey.offline.payload,
  artifactParity,
};

const gateStatus = evaluateFullGateStatus(runByKey);
const releaseDecision = buildReleaseDecision(gateStatus, runByKey);
const experimentMetadata =
  (runByKey.offline.payload.experimentMetadata as Record<string, unknown> | undefined) ??
  (runByKey.online.payload.experimentMetadata as Record<string, unknown> | undefined) ??
  null;
const releaseDecisionRecord = buildReleaseDecisionLogRecord({
  timestamp: new Date().toISOString(),
  gateStatus,
  releaseDecision,
  experimentMetadata,
});
await appendReleaseDecisionLog(runConfig.releaseDecisionsPath, releaseDecisionRecord);

writeEvalCliJson({
  gatePassed: gateStatus.gatePassed,
  checkStatuses: gateStatus.checkStatuses,
  failedChecks: gateStatus.failedChecks,
  experimentMetadata,
  releaseDecision,
  releaseDecisionLog: {
    path: runConfig.releaseDecisionsPath,
    schemaVersion: releaseDecisionRecord.schemaVersion,
  },
  runConfigWarnings: runConfig.warnings,
  preflight: {
    exitCode: runByKey.preflight.exitCode,
    ...runByKey.preflight.payload,
  },
  offline: {
    exitCode: runByKey.offline.exitCode,
    ...runByKey.offline.payload,
  },
  reviewQueueRouting: {
    exitCode: runByKey.reviewQueueRouting.exitCode,
    ...runByKey.reviewQueueRouting.payload,
  },
  online: {
    exitCode: runByKey.online.exitCode,
    ...runByKey.online.payload,
  },
  onlineEventsHygiene: {
    exitCode: runByKey.onlineEventsHygiene.exitCode,
    ...runByKey.onlineEventsHygiene.payload,
  },
});

failIfTrue(!gateStatus.gatePassed);
