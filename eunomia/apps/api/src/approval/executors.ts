/**
 * What runs once a reviewer approves an action. Each action type has its own
 * executor; an action without one is failed, never reported as run, and the
 * server refuses to start if the policy names an action with no executor.
 * Executors fail closed: a missing or malformed precondition (such as a
 * recorded consent) throws, and the approval ends as "failed", never as a
 * half-run result.
 */
import { getPortfolioOptimisation, mockStore, type SavingsStore } from "@eunomia/tools";
import { approvalActionTypesInPolicy, type ApprovalActionType } from "../agent/action-policy.js";
import { bankName, formatGbp } from "../agent/eunomia-agent.js";
import { RISK_PROFILES } from "../agent/consent.js";
import { installationToolBindings } from "../platform/tool-bindings.js";
import type { ApprovalRecord } from "./store.js";

export interface ExecutionResult {
  reply: string;
  title: string;
  rows: Array<{ label: string; value: string }>;
}

export type ApprovalExecutor = (record: ApprovalRecord) => Promise<ExecutionResult>;
export type ApprovalExecutors = Partial<Record<ApprovalActionType, ApprovalExecutor>>;

function recordedConsent(record: ApprovalRecord) {
  const consent = record.payload.consent as
    | { version?: unknown; riskProfile?: unknown; includeIsa?: unknown }
    | null
    | undefined;
  const riskProfile = RISK_PROFILES.find((profile) => profile === consent?.riskProfile);
  if (!consent || typeof consent.version !== "string" || riskProfile === undefined) {
    throw new Error("no recorded consent on this approval");
  }
  return {
    version: consent.version,
    riskProfile,
    includeIsa: consent.includeIsa === true,
  };
}

/** Where a customer's savings data comes from: the platform's system, or null for the sample data. */
export type SavingsSourceFor = ((customerId: string) => () => Promise<SavingsStore>) | null;

/**
 * The spread a reviewer approved, computed by the tool from the customer's
 * recorded consent. Every figure comes from the tool; the wording says it is
 * an illustration, not a recommendation. It reads the same data as the
 * customer's turns (fix 6): on a platform that binds its own data, the
 * spread and its product names come from that platform, never the sample.
 */
const portfolioSpread =
  (savingsFor: SavingsSourceFor): ApprovalExecutor =>
  async (record) => {
    const consent = recordedConsent(record);
    const savings = savingsFor?.(record.customerId);
    const plan = await getPortfolioOptimisation.execute(
      {
        customerConsented: true,
        riskProfile: consent.riskProfile,
        includeIsa: consent.includeIsa,
      },
      { customerId: record.customerId, ...(savings ? { savings } : {}) },
    );
    // Read once for the turn: the source above is memoised, so this asks the platform nothing new.
    const store = savings ? await savings() : mockStore;
    const lines = [...plan.allocations]
      .sort((a, b) => b.allocationMinorUnits - a.allocationMinorUnits)
      .map((allocation) => {
        const product = store.getProduct(allocation.productId)?.name ?? allocation.productId;
        return `• ${product} at ${bankName(allocation.bankGroup)}: ${formatGbp(allocation.allocationMinorUnits)} at ${allocation.annualRatePercent}%`;
      });
    const monthlyInterest = formatGbp(plan.projectedMonthlyInterestMinorUnits);
    return {
      reply: [
        `A reviewer has checked this. For a ${consent.riskProfile} profile${consent.includeIsa ? ", including ISA products" : ""}, here is an illustration of how your ${formatGbp(plan.totalInvestableMinorUnits)} could be spread. It is not a recommendation of which product is best for you.`,
        ...lines,
        `Projected monthly interest: ${monthlyInterest}.`,
      ].join("\n"),
      title: "Savings spread (illustration)",
      rows: [
        { label: "Risk profile", value: consent.riskProfile },
        {
          label: "ISA products",
          value: consent.includeIsa ? "Included" : "Excluded",
        },
        { label: "Total", value: formatGbp(plan.totalInvestableMinorUnits) },
        { label: "Projected monthly interest", value: monthlyInterest },
        { label: "Consent", value: consent.version },
        { label: "Checked by", value: record.decidedBy ?? "reviewer" },
      ],
    };
  };

/**
 * Projections have no real tool yet. They used to be recorded as "executed"
 * although nothing ran; this executor says so and fails closed, so an
 * approved projection is reported as not run until a projection tool exists.
 */
const projectionNotAvailable: ApprovalExecutor = async () => {
  throw new Error("projection simulation is not available yet");
};

export function defaultApprovalExecutors(
  savingsFor: SavingsSourceFor = installationToolBindings().savings,
): ApprovalExecutors {
  return {
    portfolio_spread: portfolioSpread(savingsFor),
    run_projection_simulation: projectionNotAvailable,
  };
}

/**
 * Start-up check: every action the policy can send to a reviewer must have an
 * executor. Without one an approved action could never run, so the server
 * refuses to start rather than discover it when a customer is waiting.
 */
export function assertExecutorsCover(executors: ApprovalExecutors): void {
  for (const actionType of approvalActionTypesInPolicy()) {
    if (executors[actionType] === undefined) {
      throw new Error(`no executor for approval action ${actionType}`);
    }
  }
}
