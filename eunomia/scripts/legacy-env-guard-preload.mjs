/**
 * Loaded with `tsx --import` before each eval CLI, so every eval entry point
 * gets the same old-name check without each file having to call it.
 */
import { assertNoLegacyEnv } from "./legacy-env-guard.mjs";

try {
  assertNoLegacyEnv();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
