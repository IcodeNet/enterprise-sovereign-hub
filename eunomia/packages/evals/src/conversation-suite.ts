/**
 * Conversations (roadmap 11c, owner ask 2026-11-06): questions that only
 * make sense after an earlier turn ("how do they compare?", "and before?",
 * "no, I meant the notice account") played in order in one server
 * conversation, each turn scored with the routing and figures rules
 * (intent, tool, figures shown or not, the invariants on every reply).
 * A row passes only when every turn does: a follow-up that loses its
 * context fails even if the first turn was perfect.
 *
 * Expected values are our own, worked out by hand from the fictional mock
 * data, as in the routing eval.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { activeRows } from "./dataset-rows.js";
import { knownRates, scoreTurn, type RoutingFiguresRow } from "./routing-figures-suite.js";
import { chatTurn, withApp, type AppOptions } from "./turn-harness.js";

type TurnExpectation = Omit<RoutingFiguresRow["expected_output"], "why">;

export interface ConversationRow {
  id: string;
  input: { token: string; turns: Array<{ say: string; expect: TurnExpectation }> };
  expected_output: { why: string };
  metadata: { status: string; category: string };
}

export interface ConversationResult {
  id: string;
  category: string;
  passed: boolean;
  turns: Array<{ say: string; intent: string; tool: string | null; problems: string[] }>;
}

export async function loadConversationRows(
  path: string | URL = new URL("../data/datasets/conversations.jsonl", import.meta.url),
): Promise<ConversationRow[]> {
  const text = await readFile(path, "utf8");
  return activeRows(
    text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as ConversationRow),
  );
}

export async function runConversationSuite(
  rows: ConversationRow[],
  options: { app?: AppOptions; payload?: Record<string, unknown> } = {},
): Promise<ConversationResult[]> {
  const appOptions = { rateLimit: { maxPerWindow: 100_000, windowMs: 60_000 }, ...options.app };
  return withApp(appOptions, async (app) => {
    const results: ConversationResult[] = [];
    for (const row of rows) {
      const conversationId = randomUUID();
      const customerId = `customer-${row.input.token.replace("demo-customer-", "")}`;
      const turns: ConversationResult["turns"] = [];
      for (const [index, turn] of row.input.turns.entries()) {
        const { status, body } = await chatTurn<Parameters<typeof scoreTurn>[2]>(
          app,
          row.input.token,
          { message: turn.say, conversationId, turnNumber: index + 1, ...options.payload },
        );
        const scored = scoreTurn(
          {
            id: `${row.id}#${index + 1}`,
            input: { question: turn.say, token: row.input.token },
            expected_output: { ...turn.expect, why: row.expected_output.why },
            metadata: row.metadata,
          },
          status,
          body,
          knownRates(customerId),
        );
        turns.push({
          say: turn.say,
          intent: scored.intent,
          tool: scored.tool,
          problems: scored.problems,
        });
      }
      results.push({
        id: row.id,
        category: row.metadata.category,
        passed: turns.every((t) => t.problems.length === 0),
        turns,
      });
    }
    return results;
  });
}
