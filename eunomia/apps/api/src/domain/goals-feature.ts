/**
 * The goals feature hook (E01, PR 6 in
 * `docs/industrialisation/13-e01-extraction-plan.md`): what the core needs
 * from a domain that keeps a customer goal, as one interface. The core (the
 * server, the chat routes and the turn pipeline) calls this hook and never
 * imports a domain's goal code. The savings goal (`goals/goals-feature.ts`)
 * registers itself here; a domain with no goals registers nothing.
 *
 * Whether goals are on for an installation is still the domain pack's
 * `features.goals` (`domains/<name>/pack.json`): the server adds the goal
 * routes, and the chat routes offer goal cues and answer goal commands, only
 * when it is true. A pack that turns goals on with no feature registered
 * stops the API as it starts.
 *
 * This file imports types only, so it is safe to load from anywhere.
 */
import type { FastifyBaseLogger, FastifyInstance, preHandlerHookHandler } from "fastify";
import type pg from "pg";
import type { Probe } from "../shared/dependency-probes.js";
import type { TurnFact, TurnRecordRef } from "../shared/turn-facts.js";

/**
 * A saved goal as the core sees it: which record and version (for the
 * trace) and what it is for (so a cue for the same purpose is not offered
 * again). The domain's own record carries more; the core passes it back to
 * the domain untouched.
 */
export interface SavedGoal extends TurnRecordRef {
  purpose: string;
}

/** The reads the core makes of a customer's goals (the chat routes, the developer view). */
export interface GoalReader {
  /** The goal in force, or null. */
  current(customerId: string): Promise<SavedGoal | null>;
  /** Every version, oldest first. */
  history(customerId: string): Promise<SavedGoal[]>;
}

/** What a customer said about their goal in a chat turn: it changed, or forget it. */
export type GoalAction = "change" | "remove";

/** The goal store opened for one server, with its readiness check. */
export interface OpenGoals {
  reader: GoalReader;
  /** Reported by /ready as `goalStore`. */
  probe: Probe;
  /** Adds the goal routes; the server calls it only when the pack has `features.goals`. */
  registerRoutes(app: FastifyInstance, authenticate: preHandlerHookHandler): void;
}

export interface GoalsFeature {
  /**
   * Opens the goal store: `given` when a test passes one, else PostgreSQL
   * when there is a database pool, else memory.
   */
  open(options: { given?: GoalReader; pool: pg.Pool | null; log: FastifyBaseLogger }): OpenGoals;
  /** A goal the customer seems to be saving for, offered as a question only; null when none. */
  detectCue(message: string): { purpose: string; sentence: string } | null;
  /** "My goal has changed" or "forget my goal"; null for anything else. */
  detectCommand(message: string): GoalAction | null;
  /** The short reply to a goal command. */
  commandReply(command: GoalAction, hasGoal: boolean): string;
  /** The goal as facts the reply may restate (also evidence for the grounding check). */
  facts(goal: SavedGoal): TurnFact[];
}

let registered: GoalsFeature | null = null;

/** Called once by the domain's goal code as it loads. */
export function registerGoalsFeature(feature: GoalsFeature): void {
  registered = feature;
}

/** The registered goals feature, or null when no domain registered one. */
export function goalsFeature(): GoalsFeature | null {
  return registered;
}

/** Why a turn or a start stops when a pack turns goals on and nothing registered the feature. */
export const NO_GOALS_FEATURE =
  "the domain pack turns goals on, but no goals feature is registered";

/**
 * The goals feature as a domain pack's `features.goals` allows it:
 * - `false` (goals off for this installation): null, whatever is registered.
 * - `true` (goals on): the registered feature. None registered is a broken
 *   installation, so this throws rather than quietly dropping goal commands,
 *   cues and facts. The server already refuses to start in that case
 *   (`goalsFor` in server.ts); this covers code that runs outside it.
 * - `undefined` (no pack given, as in unit tests of the turn steps): the
 *   registered feature, or null, as before.
 */
export function goalsFeatureFor(goalsOn: boolean | undefined): GoalsFeature | null {
  if (goalsOn === false) return null;
  if (goalsOn === true && !registered) throw new Error(NO_GOALS_FEATURE);
  return registered;
}
