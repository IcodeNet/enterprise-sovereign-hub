/**
 * Turn facts: the small, domain-neutral shapes the core uses to describe
 * what was in force for one chat turn. They used to live in
 * `goals/goal-facts.ts` (savings goals), which made the trace, the turn
 * outcome and the public API import savings code just to name a type
 * (E01, PR 3 in `docs/industrialisation/13-e01-extraction-plan.md`).
 *
 * Nothing here knows what a goal is. A domain fills these in; a domain with
 * nothing of the kind leaves them out. The savings goal code re-exports them
 * under their old names (`GoalFact`, `GoalRef`, `goalRef`), so it is unchanged.
 */

/**
 * One fact the composer (the part that writes the reply) may restate, as a
 * label and a value, for example "Target amount" and "£30,000.00". The same
 * facts are counted as evidence by the grounding check, so a reply that
 * repeats one is backed by evidence and any other figure is not.
 */
export interface TurnFact {
  label: string;
  value: string;
}

/**
 * Which saved customer record, and which version of it, was in force for a
 * turn, as the trace stores it. The field is named `goalId` because that is
 * the name already written in stored traces and returned by the API;
 * renaming it would change stored data and the API, so it stays.
 */
export interface TurnRecordRef {
  goalId: string;
  version: number;
}

/**
 * The reference to record in the trace for a turn: the record's id and
 * version, or null when there is none. Accepts any record that carries those
 * two fields (a savings goal does), and copies only them.
 */
export function turnRecordRef(record: TurnRecordRef | null | undefined): TurnRecordRef | null {
  return record ? { goalId: record.goalId, version: record.version } : null;
}
