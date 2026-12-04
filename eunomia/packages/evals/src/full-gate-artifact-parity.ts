import { readFile } from "node:fs/promises";

export interface EvalDashboardsArtifactParity {
  passed: boolean;
  reason: string;
  offlineGatePassed: boolean | null;
  artifactGatePassed: boolean | null;
  artifactPath: string | null;
}

function readOfflineGatePassed(payload: Record<string, unknown>): boolean | null {
  return typeof payload.gatePassed === "boolean" ? payload.gatePassed : null;
}

function readArtifactPath(payload: Record<string, unknown>): string | null {
  const artifact = payload.evalDashboardsArtifact;
  if (typeof artifact !== "object" || artifact === null) {
    return null;
  }

  const outputPath = (artifact as Record<string, unknown>).outputPath;
  return typeof outputPath === "string" && outputPath.length > 0 ? outputPath : null;
}

function readArtifactGatePassed(parsed: unknown): boolean | null {
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }

  const metadata = (parsed as Record<string, unknown>).metadata;
  if (typeof metadata !== "object" || metadata === null) {
    return null;
  }

  const gatePassed = (metadata as Record<string, unknown>).gatePassed;
  return typeof gatePassed === "boolean" ? gatePassed : null;
}

export async function validateEvalDashboardsArtifactParity(
  offlinePayload: Record<string, unknown>,
): Promise<EvalDashboardsArtifactParity> {
  const offlineGatePassed = readOfflineGatePassed(offlinePayload);
  const artifactPath = readArtifactPath(offlinePayload);

  if (offlineGatePassed === null) {
    return {
      passed: false,
      reason: "offline gate payload missing gatePassed boolean",
      offlineGatePassed,
      artifactGatePassed: null,
      artifactPath,
    };
  }

  if (artifactPath === null) {
    return {
      passed: false,
      reason: "offline gate payload missing evalDashboardsArtifact outputPath",
      offlineGatePassed,
      artifactGatePassed: null,
      artifactPath,
    };
  }

  let artifactText: string;
  try {
    artifactText = await readFile(artifactPath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      reason: `could not read eval-dashboards artifact: ${message}`,
      offlineGatePassed,
      artifactGatePassed: null,
      artifactPath,
    };
  }

  let parsedArtifact: unknown;
  try {
    parsedArtifact = JSON.parse(artifactText);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      reason: `eval-dashboards artifact is not valid JSON: ${message}`,
      offlineGatePassed,
      artifactGatePassed: null,
      artifactPath,
    };
  }

  const artifactGatePassed = readArtifactGatePassed(parsedArtifact);
  if (artifactGatePassed === null) {
    return {
      passed: false,
      reason: "eval-dashboards artifact missing metadata.gatePassed boolean",
      offlineGatePassed,
      artifactGatePassed,
      artifactPath,
    };
  }

  if (artifactGatePassed !== offlineGatePassed) {
    return {
      passed: false,
      reason: `eval-dashboards artifact gatePassed=${String(artifactGatePassed)} does not match offline gatePassed=${String(offlineGatePassed)}`,
      offlineGatePassed,
      artifactGatePassed,
      artifactPath,
    };
  }

  return {
    passed: true,
    reason: "eval-dashboards artifact gate verdict matches offline gate output",
    offlineGatePassed,
    artifactGatePassed,
    artifactPath,
  };
}
