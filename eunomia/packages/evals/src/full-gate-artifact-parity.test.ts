import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { validateEvalDashboardsArtifactParity } from "./full-gate-artifact-parity.js";
import { withTempDir } from "./test-temp-dir.js";

test("validateEvalDashboardsArtifactParity passes when artifact verdict matches offline gate", async () => {
  await withTempDir("eunomia-artifact-parity-pass-", async (sandboxDir) => {
    const artifactPath = join(sandboxDir, "artifact.json");
    await mkdir(sandboxDir, { recursive: true });
    await writeFile(
      artifactPath,
      JSON.stringify({
        metadata: {
          gatePassed: true,
        },
      }),
      "utf8",
    );

    const parity = await validateEvalDashboardsArtifactParity({
      gatePassed: true,
      evalDashboardsArtifact: {
        outputPath: artifactPath,
      },
    });

    assert.equal(parity.passed, true);
    assert.match(parity.reason, /matches offline gate output/);
  });
});

test("validateEvalDashboardsArtifactParity fails closed when artifact is missing", async () => {
  const parity = await validateEvalDashboardsArtifactParity({
    gatePassed: true,
    evalDashboardsArtifact: {
      outputPath: "/tmp/not-there-artifact.json",
    },
  });

  assert.equal(parity.passed, false);
  assert.match(parity.reason, /could not read eval-dashboards artifact/);
});

test("validateEvalDashboardsArtifactParity fails closed on gate mismatch", async () => {
  await withTempDir("eunomia-artifact-parity-mismatch-", async (sandboxDir) => {
    const artifactPath = join(sandboxDir, "artifact.json");
    await mkdir(sandboxDir, { recursive: true });
    await writeFile(
      artifactPath,
      JSON.stringify({
        metadata: {
          gatePassed: false,
        },
      }),
      "utf8",
    );

    const parity = await validateEvalDashboardsArtifactParity({
      gatePassed: true,
      evalDashboardsArtifact: {
        outputPath: artifactPath,
      },
    });

    assert.equal(parity.passed, false);
    assert.match(parity.reason, /does not match offline gatePassed=true/);
  });
});

test("validateEvalDashboardsArtifactParity fails closed when metadata gate verdict is malformed", async () => {
  await withTempDir("eunomia-artifact-parity-malformed-", async (sandboxDir) => {
    const artifactPath = join(sandboxDir, "artifact.json");
    await mkdir(sandboxDir, { recursive: true });
    await writeFile(
      artifactPath,
      JSON.stringify({
        metadata: {
          gatePassed: "true",
        },
      }),
      "utf8",
    );

    const parity = await validateEvalDashboardsArtifactParity({
      gatePassed: true,
      evalDashboardsArtifact: {
        outputPath: artifactPath,
      },
    });

    assert.equal(parity.passed, false);
    assert.match(parity.reason, /missing metadata.gatePassed boolean/);
  });
});
