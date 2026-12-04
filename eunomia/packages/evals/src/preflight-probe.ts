import { readFile } from "node:fs/promises";
import { failIfTrue, writeEvalCliJson } from "./cli-runtime.js";
import { buildEvalRunConfigFromEnv } from "./eval-run-config.js";
import { baselineEvalCases } from "./eval-cases.js";
import {
  parseReviewQueueText,
  parseReviewerDecisionsText,
  validateReviewQueueAgainstEvalCases,
  validateReviewerDecisionsAgainstEvalCases,
} from "./review-queue.js";
import { getAvailableProducts, searchFaq } from "@eunomia/tools";
import { configDriftCheck, dependencyChecks } from "./preflight-environment.js";

interface PreflightCheck {
  name: string;
  passed: boolean;
  detail: string;
}

const retrievalQuery = "notice account withdrawal penalty";
const probeContext = { customerId: "customer-001" } as const;

const runConfig = buildEvalRunConfigFromEnv(process.env);
if (runConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${runConfig.warnings.length} eval run env override(s) were invalid or deprecated and fallback values were used`,
  );
}

const checks: PreflightCheck[] = [];

try {
  const products = await Promise.resolve(getAvailableProducts.execute({}, probeContext));
  getAvailableProducts.output.parse(products);
  checks.push({
    name: "retrieval-products-catalog",
    passed: products.length > 0,
    detail:
      products.length > 0
        ? `product catalog fixture is available (${products.length} product(s))`
        : "product catalog fixture is empty",
  });
} catch (error) {
  checks.push({
    name: "retrieval-products-catalog",
    passed: false,
    detail:
      error instanceof Error
        ? `product catalog preflight failed: ${error.message}`
        : "product catalog preflight failed",
  });
}

try {
  const faqHits = await Promise.resolve(
    searchFaq.execute({ query: retrievalQuery, limit: 3 }, probeContext),
  );
  searchFaq.output.parse(faqHits);
  checks.push({
    name: "retrieval-faq-corpus",
    passed: faqHits.length > 0,
    detail:
      faqHits.length > 0
        ? `retrieval fixture returned ${faqHits.length} citation(s) for probe query`
        : "retrieval fixture returned no citations for probe query",
  });
} catch (error) {
  checks.push({
    name: "retrieval-faq-corpus",
    passed: false,
    detail:
      error instanceof Error
        ? `retrieval fixture preflight failed: ${error.message}`
        : "retrieval fixture preflight failed",
  });
}

async function checkReviewQueueJsonl(path: string): Promise<PreflightCheck> {
  try {
    const content = await readFile(path, "utf8");
    const parsed = parseReviewQueueText(content);
    const validation = validateReviewQueueAgainstEvalCases(parsed.items, baselineEvalCases);
    const hasMetadataIssues =
      validation.unknownEvalCaseIds.length > 0 || validation.metadataMismatches.length > 0;

    const metadataDetail = hasMetadataIssues
      ? `unknownCaseIds=${validation.unknownEvalCaseIds.length}, metadataMismatches=${validation.metadataMismatches.length}`
      : "metadata link is valid";

    return {
      name: "policy-review-queue-jsonl",
      passed: parsed.invalidLineCount === 0 && !hasMetadataIssues,
      detail:
        parsed.invalidLineCount === 0 && !hasMetadataIssues
          ? `review queue JSONL is valid (${parsed.items.length}/${parsed.totalNonEmptyLines} valid line(s)); ${metadataDetail}`
          : `review queue JSONL contract failed: malformed=${parsed.invalidLineCount}, ${metadataDetail}`,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        name: "policy-review-queue-jsonl",
        passed: true,
        detail: "review queue JSONL not found yet (treated as empty)",
      };
    }

    return {
      name: "policy-review-queue-jsonl",
      passed: false,
      detail:
        error instanceof Error
          ? `review queue JSONL preflight failed: ${error.message}`
          : "review queue JSONL preflight failed",
    };
  }
}

async function checkReviewerDecisionsJsonl(path: string): Promise<PreflightCheck> {
  try {
    const content = await readFile(path, "utf8");
    const parsed = parseReviewerDecisionsText(content);
    const validation = validateReviewerDecisionsAgainstEvalCases(
      parsed.decisions,
      baselineEvalCases,
    );
    const hasUnknownCaseIds = validation.unknownEvalCaseIds.length > 0;
    const metadataDetail = hasUnknownCaseIds
      ? `unknownCaseIds=${validation.unknownEvalCaseIds.length}`
      : "case links are valid";

    return {
      name: "evaluator-reviewer-decisions-jsonl",
      passed: parsed.invalidLineCount === 0 && !hasUnknownCaseIds,
      detail:
        parsed.invalidLineCount === 0 && !hasUnknownCaseIds
          ? `reviewer decisions JSONL is valid (${parsed.decisions.length}/${parsed.totalNonEmptyLines} valid line(s)); ${metadataDetail}`
          : `reviewer decisions JSONL contract failed: malformed=${parsed.invalidLineCount}, ${metadataDetail}`,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        name: "evaluator-reviewer-decisions-jsonl",
        passed: true,
        detail: "reviewer decisions JSONL not found yet (treated as empty)",
      };
    }

    return {
      name: "evaluator-reviewer-decisions-jsonl",
      passed: false,
      detail:
        error instanceof Error
          ? `reviewer decisions JSONL preflight failed: ${error.message}`
          : "reviewer decisions JSONL preflight failed",
    };
  }
}

checks.push(await checkReviewQueueJsonl(runConfig.reviewQueuePath));
checks.push(await checkReviewerDecisionsJsonl(runConfig.reviewerDecisionsPath));
// Roadmap 5: the environment, before any case runs.
checks.push(...(await dependencyChecks(process.env)));
checks.push(
  await configDriftCheck(
    process.env,
    process.env.EUNOMIA_CONFIG_FINGERPRINT_PATH ?? "data/eval-config-fingerprint.json",
  ),
);

const failures = checks.filter((check) => !check.passed).map((check) => check.detail);
const gatePassed = failures.length === 0;

writeEvalCliJson({
  gatePassed,
  runConfigWarnings: runConfig.warnings,
  probe: {
    timestamp: new Date().toISOString(),
    probeType: "retrieval-and-evaluator-contract",
    dataSource: "in-memory-mock-store",
    retrievalQuery,
    checks,
  },
  failures,
});

failIfTrue(!gatePassed);
