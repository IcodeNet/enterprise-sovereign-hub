import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertNoLegacyEnv } from "../../../../scripts/legacy-env-guard.mjs";

function loadDotenvIfPresent(path: string) {
  try {
    process.loadEnvFile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }

    throw error;
  }
}

/**
 * Fast startup preflight used by the pre-push hook.
 *
 * Why this exists:
 * - test/e2e can pass with injected env vars,
 * - but local `pnpm dev:api` still fails if auth/CORS env is missing.
 *
 * This check loads the real app with the current shell/.env variables, waits for
 * Fastify readiness, then closes immediately. It is fast and catches missing
 * required env before push.
 */
async function main() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  loadDotenvIfPresent(join(scriptDir, "..", "..", ".env"));
  assertNoLegacyEnv(process.env);

  const { buildApp } = await import("../server.js");
  const app = buildApp();
  await app.ready();
  await app.close();
  console.log("prepush-startup-check: ok");
}

main().catch((error) => {
  console.error("prepush-startup-check: failed");
  console.error(error);
  process.exit(1);
});
