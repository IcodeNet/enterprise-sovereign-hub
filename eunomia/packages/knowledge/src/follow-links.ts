/**
 * Reviewed links, followed one hop (roadmap 9, FAQ plan part 7; plan,
 * "Knowledge"). A unit that depends on another cannot be understood alone:
 * "your money moves to the holding account" needs what the holding account
 * is. So after search, each retrieved unit's depends_on links are followed,
 * once:
 * - One hop only: a unit added by a link does not bring its own links, so
 *   the context cannot grow along a chain.
 * - Only depends_on is followed. contrasts_with marks look-alikes (kept apart,
 *   never added); same_as and conflicts_with are settled at setup.
 * - Never across customer types: a linked unit for another segment is skipped.
 * The plan's other case, a question naming two areas, is met by search
 * itself today (the combinatory row retrieves both units without a link).
 */
import type { FaqUnit } from "./parse.js";
import type { RetrievedUnit } from "./retrieval-score.js";
import type { BundleLink } from "./setup-check.js";

export function followLinks(
  retrieved: RetrievedUnit[],
  units: FaqUnit[],
  links: BundleLink[],
): RetrievedUnit[] {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const result = [...retrieved];
  const present = new Set(retrieved.map((r) => r.id));
  for (const hit of retrieved) {
    const from = byId.get(hit.id);
    for (const link of links) {
      if (link.type !== "depends_on" || link.from !== hit.id || present.has(link.to)) continue;
      const to = byId.get(link.to);
      if (!to || to.segment !== from?.segment) continue;
      result.push({ id: to.id, text: `${to.question}\n${to.answer}` });
      present.add(to.id);
    }
  }
  return result;
}
