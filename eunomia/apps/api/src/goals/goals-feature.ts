/**
 * The savings goal as a domain feature (E01, PR 6 in
 * `docs/industrialisation/13-e01-extraction-plan.md`): the goal store, the
 * goal cues and commands, the goal facts and the goal routes, offered to the
 * core through the hook in `domain/goals-feature.ts`. The core calls the hook
 * and never imports this folder.
 *
 * It registers itself as this module loads. It is loaded with the savings
 * domain's code (`domain/routers/savings.ts` imports it), which the core
 * loads today; PR 4's savings bootstrap will take that over. Loading it turns
 * nothing on: the server and the chat routes use it only where the domain
 * pack has `features.goals`.
 */
import {
  registerGoalsFeature,
  type GoalsFeature,
  type OpenGoals,
} from "../domain/goals-feature.js";
import type { Probe } from "../shared/dependency-probes.js";
import {
  detectGoalCommand,
  detectGoalCue,
  goalCommandReply,
  goalSuggestionSentence,
} from "./goal-cues.js";
import { goalFacts } from "./goal-facts.js";
import { registerGoalRoutes } from "./goal-routes.js";
import { MemoryGoalStore, type GoalRecord, type GoalStore } from "./goal-store.js";
import { PostgresGoalStore } from "./postgres-goal-store.js";

/** An opened store with its readiness check and its routes. */
function opened(store: GoalStore, probe: Probe): OpenGoals {
  return {
    reader: store,
    probe,
    registerRoutes: (app, authenticate) => registerGoalRoutes(app, store, authenticate),
  };
}

export const savingsGoals: GoalsFeature = {
  /**
   * Goals in Postgres when EUNOMIA_DATABASE_URL is set (decision 0001): the
   * table is created on start, and the pool closes with the server. Without
   * it, goals are kept in memory and lost on restart: fine for tests, said
   * loudly in development, and reported by /ready.
   */
  open({ given, pool, log }) {
    // A test passes its own savings goal store (a MemoryGoalStore).
    if (given) return opened(given as GoalStore, async () => ({ status: "ok" }));
    if (!pool) {
      if (process.env.NODE_ENV !== "test") {
        log.warn(
          "EUNOMIA_DATABASE_URL not set: goals are kept in memory and lost on restart (pnpm db:up)",
        );
      }
      return opened(new MemoryGoalStore(), async () => ({
        status: "not configured",
        detail: "goals in memory",
      }));
    }
    const store = new PostgresGoalStore(pool);
    const ready = store.ready();
    ready.catch((error: unknown) => log.error({ err: error }, "goal table migration failed"));
    return opened(store, async () => {
      try {
        await ready;
        await pool.query("select 1");
        return { status: "ok" };
      } catch (error) {
        // /ready is public: the database's own error (host, port, role) goes to the log only.
        log.warn({ err: error }, "readiness: goal store unavailable");
        return { status: "degraded", detail: "database not reachable or table not ready" };
      }
    });
  },
  detectCue(message) {
    const cue = detectGoalCue(message);
    return cue ? { purpose: cue.purpose, sentence: goalSuggestionSentence(cue.purpose) } : null;
  },
  detectCommand: detectGoalCommand,
  commandReply: goalCommandReply,
  // The goal the core passes back is one this feature's store returned.
  facts: (goal) => goalFacts(goal as GoalRecord),
};

registerGoalsFeature(savingsGoals);
