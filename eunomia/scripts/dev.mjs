import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  LOCAL_LANGFUSE,
  buildDevEnvironment,
  planDevLangfuse,
  withLocalLangfuse,
} from "./dev-env.mjs";
import { assertNoLegacyEnv } from "./legacy-env-guard.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const LANGFUSE_READY_TIMEOUT_MS = 120_000;

/** Keys live in an untracked eunomia/.env; variables already set in the shell still win. */
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

try {
  assertNoLegacyEnv(process.env);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

async function langfuseIsReady(host) {
  try {
    const response = await fetch(`${host}/api/public/health`);
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Starts the local Langfuse and waits until it answers. Chat works without
 * Langfuse, so any problem here (Docker missing or stopped, a slow first
 * image pull) is reported once and dev carries on without traces, rather
 * than failing the whole start.
 */
async function startLocalLangfuse() {
  if (await langfuseIsReady(LOCAL_LANGFUSE.LANGFUSE_HOST)) {
    console.log("Langfuse: already running on http://localhost:3001");
    return true;
  }
  console.log("Langfuse: starting the local stack (pnpm langfuse:up)...");
  const up = spawnSync("pnpm", ["langfuse:up"], { cwd: root, stdio: "inherit" });
  if (up.status !== 0) {
    console.warn(
      "Langfuse: could not start it (is Docker running?). Starting without traces.\n" +
        "  Fix Docker and run `pnpm dev` again, or set EUNOMIA_DEV_LANGFUSE=off to skip it.",
    );
    return false;
  }
  const deadline = Date.now() + LANGFUSE_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await langfuseIsReady(LOCAL_LANGFUSE.LANGFUSE_HOST)) {
      console.log("Langfuse: ready on http://localhost:3001 (sign in: eunomia@example.com)");
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  console.warn(
    `Langfuse: not answering after ${LANGFUSE_READY_TIMEOUT_MS / 1000}s. Starting without traces;\n` +
      "  check `docker compose -p eunomia-langfuse -f langfuse/docker-compose.yml logs langfuse-web`.",
  );
  return false;
}

let env = buildDevEnvironment(process.env);
const langfusePlan = planDevLangfuse(env, process.argv.slice(2));
if (langfusePlan === "local") {
  if (await startLocalLangfuse()) {
    env = withLocalLangfuse(env);
  }
} else if (langfusePlan === "external") {
  console.log(`Langfuse: using ${env.LANGFUSE_HOST} from your settings (local stack not started)`);
} else {
  console.log("Langfuse: off (--no-langfuse or EUNOMIA_DEV_LANGFUSE)");
}

const pnpm = spawn(
  "pnpm",
  ["--filter", "@eunomia/api", "--filter", "@eunomia/web", "--parallel", "dev"],
  { cwd: root, env, stdio: "inherit" },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => pnpm.kill(signal));
}

pnpm.on("error", (error) => {
  console.error(`Failed to start Eunomia: ${error.message}`);
  process.exitCode = 1;
});

pnpm.on("exit", (code, signal) => {
  if (langfusePlan === "local") {
    console.log("Langfuse keeps running for the next start; stop it with `pnpm langfuse:down`.");
  }
  process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
});
