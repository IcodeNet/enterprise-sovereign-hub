import { useEffect, useState } from "react";
import type { GoalsFeature } from "../model/goals-feature";

/**
 * A domain feature's screens, loaded by the feature's name from `../features/`.
 * The core names no domain file: the bundler makes one chunk per file in that
 * folder, and the browser fetches it only when this is called. Test files are
 * left out by the `.tsx` ending.
 */
async function loadFeature(name: "goals"): Promise<GoalsFeature> {
  const module = (await import(`../features/${name}.tsx`)) as { feature: GoalsFeature };
  return module.feature;
}

/**
 * The goal screens, or null: null while the installation is read, for an
 * installation without goals (a council, which never fetches them), and if
 * they could not be loaded (the page then shows no goal, as for a council).
 */
export function useGoalsFeature(enabled: boolean): GoalsFeature | null {
  const [feature, setFeature] = useState<GoalsFeature | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    loadFeature("goals")
      .then((loaded) => {
        if (!cancelled) setFeature(loaded);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return enabled ? feature : null;
}
