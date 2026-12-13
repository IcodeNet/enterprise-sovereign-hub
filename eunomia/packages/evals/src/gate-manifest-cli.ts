/**
 * `pnpm eval:manifest` writes the gate manifest (see gate-manifest.ts) to
 * docs/industrialisation/evidence/e07-gate-manifest.json;
 * `pnpm eval:manifest --check` writes nothing and exits 1, naming what
 * changed, when any pinned input or setting differs from the committed copy.
 * Both refuse, naming the file, while a file the gate must not find exists
 * (the expected-absent list in gate-expected-absent.ts).
 * Reads files only: no case runs, no model or network call.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_OPENAI_MODELS, CATALOGUE_CHECKED_ON } from "@eunomia/api/agent/model-catalogue.js";
import { DEFAULT_OLLAMA_MODELS } from "@eunomia/api/agent/online-composer.js";
import { turnVersions } from "@eunomia/api/trace/versions.js";
import { baselineEvalCases, CRITICAL_EVAL_CASE_IDS } from "./eval-cases.js";
import { buildBaselineCompatibilityConfigFromEnv } from "./baseline-compatibility.js";
import { buildExperimentMetadataConfigFromEnv } from "./experiment-metadata.js";
import { fullGateModuleSpecs } from "./full-gate-decision.js";
import { EXPECTED_ABSENT } from "./gate-expected-absent.js";
import { buildGatePolicyConfigFromEnv } from "./gate-policy-config.js";
import {
  buildGateManifest,
  collectImportedFiles,
  describeManifestDrift,
  describePresentExpectedAbsent,
  presentExpectedAbsent,
  serialiseGateManifest,
  type GateManifestSpec,
} from "./gate-manifest.js";
import { buildOnlinePolicyFromEnv } from "./online-policy.js";
import { buildPolicyAuditSloPolicyConfigFromEnv } from "./policy-audit-slo-policy.js";
import { configFingerprint } from "./preflight-environment.js";
import { buildScoreConfigContract } from "./score-config.js";

/** The `eunomia/` folder: this file is eunomia/packages/evals/src/gate-manifest-cli.ts. */
const ROOT = resolve(import.meta.dirname, "../../..");
export const GATE_MANIFEST_PATH = "docs/industrialisation/evidence/e07-gate-manifest.json";

const WORKSPACE_PACKAGES: Record<string, string> = {
  "@eunomia/api": "apps/api",
  "@eunomia/client": "packages/client",
  "@eunomia/design-tokens": "packages/design-tokens",
  "@eunomia/knowledge": "packages/knowledge",
  "@eunomia/pipeline": "packages/pipeline",
  "@eunomia/savings-engine": "packages/savings-engine",
  "@eunomia/tools": "packages/tools",
};

const ENTRY_POINTS = [
  "scripts/legacy-env-guard-preload.mjs",
  "packages/evals/src/full-gate-runner.ts",
  ...fullGateModuleSpecs.map((spec) => `packages/evals/${spec.modulePath}`),
];

const DATA_FILES = [
  {
    path: "packages/evals/data/eval-config-fingerprint.json",
    reason:
      "the accepted configuration (prompt versions, data version, the reply checks' version, classifier settings: the classifier decides what kind of question a message is); the preflight check (run before any case) fails if the running configuration differs",
  },
  {
    path: "clients/eunomia/instance.json",
    reason: "the default installation ('eunomia'): which domain pack and settings the app loads",
  },
  {
    path: "domains/savings/pack.json",
    reason:
      "the savings domain pack: intents (the kinds of question it recognises), tools and wording the cases are answered with",
  },
  {
    path: "domains/savings/protection-rule.json",
    reason:
      "the FSCS (Financial Services Compensation Scheme, the UK scheme that protects savings if a bank fails) protection rule: the limit per person per bank and the date it applies from, which the coverage replies use",
  },
  {
    path: "domains/savings/sample-data/accounts.json",
    reason: "the mock customers' accounts the tool cases read",
  },
  {
    path: "domains/savings/sample-data/products.json",
    reason: "the mock savings products the product cases read",
  },
  {
    path: "domains/savings/sample-data/faqs.json",
    reason: "the FAQ (frequently asked questions) answers the knowledge cases read",
  },
  {
    path: "packages/design-tokens/tokens.json",
    reason:
      "the colour tokens (the named colours of the design) the app checks for readable contrast when it starts",
  },
];

const CONFIG_FILES = [
  { path: "package.json", reason: "defines `pnpm eval:gate` and the pinned pnpm version" },
  {
    path: "packages/evals/package.json",
    reason: "defines the gate script and its preload; pins the evals package's dependencies",
  },
  {
    path: "packages/evals/tsconfig.json",
    reason: "how tsx (the tool that runs TypeScript files directly) compiles the gate's code",
  },
  { path: "pnpm-workspace.yaml", reason: "which workspace packages exist" },
  {
    path: "pnpm-lock.yaml",
    reason:
      "the lockfile: the exact version of every third-party package (installed with --frozen-lockfile, which fails rather than change a version)",
  },
  ...Object.values(WORKSPACE_PACKAGES).map((dir) => ({
    path: `${dir}/package.json`,
    reason: "how a workspace package is resolved (its main file or exports)",
  })),
];

/** Environment variable names the gate's code reads; set at run time, each overrides a pinned setting. */
function environmentVariablesRead(files: string[]): string[] {
  const names = new Set<string>();
  const constants = new Set<string>();
  for (const file of files) {
    const text = readFileSync(resolve(ROOT, file), "utf8");
    for (const match of text.matchAll(
      // A whole upper-case name, not a prefix built in a template string.
      /\b(?:EUNOMIA|LANGFUSE|OPENAI|AZURE_OPENAI)_[A-Z0-9_]*[A-Z0-9]\b(?!_)/g,
    )) {
      names.add(match[0]);
    }
    // A code constant with the same shape (OPENAI_CLOUD) is not an environment variable.
    for (const match of text.matchAll(/\b(?:const|let|var)\s+([A-Z][A-Z0-9_]*)\b/g)) {
      constants.add(match[1] as string);
    }
  }
  return [...names].filter((name) => !constants.has(name)).sort();
}

const OUTPUT_PATH_VARIABLES = [
  "EUNOMIA_EVAL_DASHBOARDS_ARTIFACT_DIR",
  "EUNOMIA_EVAL_RUN_LOG_PATH",
  "EUNOMIA_ONLINE_AUTOMATION_DECISIONS_PATH",
  "EUNOMIA_ONLINE_EVAL_EVENTS_PATH",
  "EUNOMIA_POLICY_AUDIT_PATH",
  "EUNOMIA_RELEASE_DECISIONS_PATH",
  "EUNOMIA_REVIEW_QUEUE_PATH",
  "EUNOMIA_REVIEWER_DECISIONS_PATH",
];

export function buildManifestSpec(): GateManifestSpec {
  // Settings as the gate sees them with no overrides: each builder given an empty environment.
  const empty = {};
  const gatePolicy = buildGatePolicyConfigFromEnv(empty).policy;
  const onlinePolicy = buildOnlinePolicyFromEnv(empty);
  const versions = turnVersions(empty);
  const codeFiles = collectImportedFiles(ROOT, ENTRY_POINTS, WORKSPACE_PACKAGES);
  return {
    root: ROOT,
    entryPoints: ENTRY_POINTS,
    workspacePackages: WORKSPACE_PACKAGES,
    dataFiles: DATA_FILES,
    configFiles: CONFIG_FILES,
    expectedAbsent: EXPECTED_ABSENT,
    details: {
      cases: {
        source: "packages/evals/src/eval-cases.ts",
        count: baselineEvalCases.length,
        ids: baselineEvalCases.map((testCase) => testCase.id),
        criticalIds: [...CRITICAL_EVAL_CASE_IDS],
      },
      versions: {
        composePrompt: versions.composePrompt,
        classifyPrompt: versions.classifyPrompt,
        data: versions.data,
        verifierSet: versions.verifierSet,
        configFingerprint: configFingerprint(empty),
      },
      settings: {
        gatePolicy,
        onlinePolicy,
        policyAuditSloPolicy: buildPolicyAuditSloPolicyConfigFromEnv(empty).policy,
        scoreConfig: buildScoreConfigContract(gatePolicy, onlinePolicy),
        experimentMetadata: buildExperimentMetadataConfigFromEnv(empty).metadata,
        baselineCompatibilityMode: buildBaselineCompatibilityConfigFromEnv(empty).mode,
      },
      models: {
        usedByTheGate: "none: every case is answered without a language model",
        classifier:
          "rule (the deterministic keyword classifier; the suite forces EUNOMIA_PRIMARY_CLASSIFIER=rule for every case)",
        composer:
          "none (the composer is the step that writes the reply; the gate's chat turns do not ask for a live model, so the reply is built from the tool evidence alone)",
        definedButNotUsedOffline: {
          localOllamaPanel: DEFAULT_OLLAMA_MODELS,
          openAiDefaults: DEFAULT_OPENAI_MODELS,
          openAiCatalogueCheckedOn: CATALOGUE_CHECKED_ON,
        },
      },
      environment: {
        rule: "run with none of these set, except the output paths, to get the pinned settings",
        outputPathVariables: OUTPUT_PATH_VARIABLES,
        variablesRead: environmentVariablesRead(codeFiles),
      },
      toolchain: {
        packageManager: (
          JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
            packageManager?: string;
          }
        ).packageManager,
        install: "pnpm install --frozen-lockfile",
        node: "22 (the major version the Eunomia pull-request checks use: .github/workflows/eunomia-pr.yml)",
      },
    },
  };
}

/** The two lines every --check failure ends with, so a pull request author knows exactly what to do. */
const HOW_TO_FIX = [
  "To fix: from the eunomia/ folder run pnpm eval:manifest, then commit the updated",
  `${GATE_MANIFEST_PATH} with your change (check the differences above are ones you meant).`,
];

function main(): void {
  const check = process.argv.includes("--check");
  const stray = describePresentExpectedAbsent(presentExpectedAbsent(ROOT, EXPECTED_ABSENT));
  if (stray.length > 0) {
    console.error(`gate manifest ${check ? "check failed" : "not written"}:`);
    for (const line of stray) console.error(line);
    process.exit(1);
  }
  const manifest = buildGateManifest(buildManifestSpec());
  const target = resolve(ROOT, GATE_MANIFEST_PATH);
  if (!check) {
    writeFileSync(target, serialiseGateManifest(manifest), "utf8");
    console.log(
      `gate manifest written: ${GATE_MANIFEST_PATH} (${manifest.inputs.count} inputs, combined ${manifest.inputs.combinedSha256.slice(0, 12)})`,
    );
    return;
  }
  let committed = "";
  try {
    committed = readFileSync(target, "utf8");
  } catch {
    console.error(`gate manifest missing: ${GATE_MANIFEST_PATH}`);
    for (const line of HOW_TO_FIX) console.error(line);
    process.exit(1);
  }
  const drift = describeManifestDrift(committed, manifest);
  if (drift.length > 0) {
    console.error(`gate manifest out of date (${drift.length} difference(s)):`);
    for (const line of drift) console.error(`- ${line}`);
    for (const line of HOW_TO_FIX) console.error(line);
    process.exit(1);
  }
  console.log(
    `gate manifest matches: ${manifest.inputs.count} inputs, combined ${manifest.inputs.combinedSha256.slice(0, 12)}`,
  );
}

main();
