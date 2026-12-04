import { verifyPolicyAuditChain } from "@eunomia/api/policy-audit/store.js";
import { evaluateOnlineDrift, type OnlineEvalEvent } from "./online-drift-evaluator.js";
import { buildMonitorConfigFromEnv } from "./monitor-config.js";
import { readOnlineEvents } from "./online-events-log.js";
import {
  appendOnlineAutomationLog,
  buildOnlineAutomationDecision,
  buildOnlineAutomationLogRecord,
} from "./online-automation-log.js";
import { buildRevalidationTriggers } from "./online-revalidation-triggers.js";
import { buildOnlinePolicyConfigFromEnv } from "./online-policy.js";
import { buildGatePolicyFromEnv } from "./gate-policy-config.js";
import { buildPolicyAuditSloPolicyConfigFromEnv } from "./policy-audit-slo-policy.js";
import { summarizePolicyAuditSlo, type PolicyAuditSloPolicy } from "./policy-audit-slo.js";
import { buildScoreConfigContract } from "./score-config.js";
import { buildExperimentMetadataConfigFromEnv } from "./experiment-metadata.js";
import { failIfTrue, writeEvalCliJson } from "./cli-runtime.js";

const monitorConfig = buildMonitorConfigFromEnv(process.env);
const eventsPath = monitorConfig.eventsPath;
const policyAuditPath = monitorConfig.policyAuditPath;
const onlineAutomationDecisionsPath = monitorConfig.onlineAutomationDecisionsPath;
const policyAuditSloConfig = buildPolicyAuditSloPolicyConfigFromEnv(process.env);
const policyAuditSloPolicy: PolicyAuditSloPolicy = policyAuditSloConfig.policy;
const experimentMetadataConfig = buildExperimentMetadataConfigFromEnv(process.env);
const experimentMetadata = experimentMetadataConfig.metadata;

const onlinePolicyConfig = buildOnlinePolicyConfigFromEnv(process.env);
const onlinePolicy = onlinePolicyConfig.policy;
if (onlinePolicyConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${onlinePolicyConfig.warnings.length} online policy env override(s) were invalid and fell back to defaults`,
  );
}

if (monitorConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${monitorConfig.warnings.length} monitor path env override(s) were invalid and fell back to defaults`,
  );
}

if (policyAuditSloConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${policyAuditSloConfig.warnings.length} policy-audit SLO env override(s) were invalid and fell back to defaults`,
  );
}

if (experimentMetadataConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${experimentMetadataConfig.warnings.length} experiment metadata env override(s) were invalid and fallback values were used`,
  );
}

const eventsRead = await readOnlineEvents(eventsPath);
const events: OnlineEvalEvent[] = eventsRead.events;
const ingestionFailed = eventsRead.invalidLineCount > 0;
if (eventsRead.invalidLineCount > 0) {
  console.warn(
    `[eunomia-evals] ignored ${eventsRead.invalidLineCount} invalid online event line(s)`,
  );
}
const summary = evaluateOnlineDrift(events, onlinePolicy);
const scoreConfig = buildScoreConfigContract(buildGatePolicyFromEnv(process.env), onlinePolicy);
const revalidationTriggers = buildRevalidationTriggers(summary, onlinePolicy);
const policyAuditVerification = await verifyPolicyAuditChain(policyAuditPath, {
  allowMissing: !policyAuditSloPolicy.requireFile,
});
const policyAuditSlo = summarizePolicyAuditSlo(policyAuditVerification, policyAuditSloPolicy);

const rollbackRecommended =
  summary.rollbackRecommended || (policyAuditSlo.breached && policyAuditSloPolicy.enforced);
const freezeRecommended =
  summary.freezeRecommended ||
  ingestionFailed ||
  (policyAuditSlo.breached && policyAuditSloPolicy.enforced);
const onlineReasons = ingestionFailed
  ? [
      ...summary.reasons,
      `invalid online event lines detected: ${eventsRead.invalidLineCount}; sanitize or repair events file before release routing`,
    ]
  : summary.reasons;
const onlineAutomation = buildOnlineAutomationDecision({
  rollbackRecommended,
  freezeRecommended,
  onlineReasons,
  topGateFailures: summary.gateFailureSignals.topFailures,
  policyAuditBreach: policyAuditSlo.breached,
  policyAuditReasons: policyAuditSlo.reasons,
  policyAuditEnforced: policyAuditSloPolicy.enforced,
});

const onlineAutomationLogRecord = buildOnlineAutomationLogRecord({
  timestamp: new Date().toISOString(),
  consideredEvents: summary.consideredEvents,
  windowPassRate: summary.windowPassRate,
  windowHighRiskFailures: summary.windowHighRiskFailures,
  consecutiveGateFailures: summary.consecutiveGateFailures,
  decision: onlineAutomation,
});
await appendOnlineAutomationLog(onlineAutomationDecisionsPath, onlineAutomationLogRecord);

const liveSignals = {
  classifierSignals: summary.classifierSignals,
  reviewerSignals: summary.reviewerSignals,
  calibrationWarning: summary.calibrationWarning,
  gateFailureSignals: summary.gateFailureSignals,
  scoreAnalytics: summary.scoreAnalytics,
};

const releaseSignals = {
  consideredEvents: summary.consideredEvents,
  windowPassRate: summary.windowPassRate,
  windowHighRiskFailures: summary.windowHighRiskFailures,
  consecutiveGateFailures: summary.consecutiveGateFailures,
  freezeRecommended,
  rollbackRecommended,
  reasons: onlineReasons,
};

writeEvalCliJson({
  policy: onlinePolicy,
  scoreConfig,
  experimentMetadata,
  policyConfigWarnings: onlinePolicyConfig.warnings,
  monitorConfigWarnings: monitorConfig.warnings,
  policyAuditSloConfigWarnings: policyAuditSloConfig.warnings,
  experimentMetadataWarnings: experimentMetadataConfig.warnings,
  eventsPath,
  ingestion: {
    invalidLineCount: eventsRead.invalidLineCount,
  },
  liveSignals,
  releaseSignals,
  onlineAutomation,
  onlineAutomationLog: {
    path: onlineAutomationDecisionsPath,
    schemaVersion: onlineAutomationLogRecord.schemaVersion,
  },
  revalidationTriggers: {
    active: revalidationTriggers,
    policy: {
      revalidationRateBuffer: onlinePolicy.revalidationRateBuffer,
      revalidationCountBuffer: onlinePolicy.revalidationCountBuffer,
    },
  },
  summary: {
    ...summary,
    reasons: onlineReasons,
    rollbackRecommended,
    freezeRecommended,
  },
  policyAuditSlo: {
    policy: policyAuditSloPolicy,
    path: policyAuditPath,
    verification: policyAuditVerification,
    summary: policyAuditSlo,
  },
});

failIfTrue(ingestionFailed || rollbackRecommended || freezeRecommended);
