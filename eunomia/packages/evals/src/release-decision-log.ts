import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { FullGateStatus, ReleaseDecision } from "./full-gate-decision.js";

export interface ReleaseDecisionLogRecord {
  schemaVersion: "release-decision-log/v2";
  timestamp: string;
  gatePassed: boolean;
  failedChecks: FullGateStatus["failedChecks"];
  experimentMetadata: Record<string, unknown> | null;
  releaseDecision: ReleaseDecision;
}

export function buildReleaseDecisionLogRecord(params: {
  timestamp: string;
  gateStatus: FullGateStatus;
  releaseDecision: ReleaseDecision;
  experimentMetadata?: Record<string, unknown> | null;
}): ReleaseDecisionLogRecord {
  return {
    schemaVersion: "release-decision-log/v2",
    timestamp: params.timestamp,
    gatePassed: params.gateStatus.gatePassed,
    failedChecks: params.gateStatus.failedChecks,
    experimentMetadata: params.experimentMetadata ?? null,
    releaseDecision: params.releaseDecision,
  };
}

export async function appendReleaseDecisionLog(
  path: string,
  record: ReleaseDecisionLogRecord,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
}
