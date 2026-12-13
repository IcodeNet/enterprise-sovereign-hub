/**
 * The domain-neutral tool kit (E01 PR 5,
 * docs/industrialisation/13-e01-extraction-plan.md): the plumbing every
 * domain's tools share, with no savings code in it. The core imports this
 * file as `@eunomia/tools/kit`; the savings tools and their sample-data
 * store (the rest of this package) build on it and re-export it, so
 * `@eunomia/tools` still offers every name it did before.
 *
 * It must not import anything from the savings side of this package: the
 * layer boundary check (scripts/check-boundaries.mjs) treats this one file
 * as core and fails if it does.
 */
import type { z } from "zod";

/** A FAQ search the turn hands in: an installation's own corpus instead of the built-in passages. */
export type FaqSearch = (
  query: string,
  limit: number,
) => Array<{ faqId: string; title: string; excerpt: string }>;

/**
 * Every tool call runs with this authenticated scope — never trusts an ID
 * sent in a chat message. A domain's tools may widen it with their own data
 * source (the savings tools add `savings`).
 */
export interface ToolContext {
  customerId: string;
  /**
   * Where searchFaq looks, when the turn chooses (roadmap 9, owner ask
   * 2026-11-06); missing: the built-in passages. Its results still pass the
   * tool's output check.
   */
  faqSearch?: FaqSearch;
}

/**
 * A tool's input or output broke its declared schema (roadmap item 2). Not a
 * passing outage, so the caller does not retry it: the same call would break
 * the same way. Carries where it broke (paths and zod codes), never the
 * values, so a log line cannot leak a balance or a customer's details.
 */
export class ToolContractError extends Error {
  public constructor(
    public readonly tool: string,
    public readonly side: "input" | "output",
    public readonly issues: Array<{ path: string; code: string }>,
  ) {
    super(
      `${tool} ${side} broke its schema: ${issues.map((i) => `${i.path || "(root)"} ${i.code}`).join("; ")}`,
    );
    this.name = "ToolContractError";
  }
}

/**
 * Lets the API record every tool call (its input, its checked output, or the
 * error) in its traces without this package knowing about any tracing tool.
 * One process-wide observer, set once at start-up; none means no recording.
 */
export interface ToolCallObserver {
  around<T>(
    call: { tool: string; source: string; input: unknown },
    run: () => Promise<T>,
  ): Promise<T>;
}

let toolCallObserver: ToolCallObserver | null = null;

export function setToolCallObserver(observer: ToolCallObserver | null): void {
  toolCallObserver = observer;
}

/**
 * Records a tool call through the observer, if one is set: one span with its
 * input and its checked output, so every tool answer is traced alike. Used by
 * this package's own tools and for a call made outside it (a platform's own
 * tool, read by the API).
 */
export function aroundToolCall<T>(
  call: { tool: string; source: string; input: unknown },
  run: () => Promise<T>,
): Promise<T> {
  return toolCallObserver ? toolCallObserver.around(call, run) : run();
}

export function issuesOf(error: z.ZodError): Array<{ path: string; code: string }> {
  return error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code }));
}
