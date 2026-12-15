/**
 * E10 item 6: the real server, started the way the API image starts it
 * (`node`, no `pnpm` in between), stops gracefully when sent SIGTERM, the
 * signal a container platform sends to stop a container. The signal goes to
 * the child process only, never to the test runner. When EUNOMIA_DATABASE_URL
 * is set (CI's PostgreSQL service), the child uses the database too, so the
 * exit code also covers ending the pool and releasing the server lock.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT_CLEAN } from "./shared/graceful-stop.js";

const API_PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
/** How long the child may take to start answering /health. */
const START_LIMIT_MS = 30_000;
/** How long the child may take to exit after SIGTERM; nothing is running, so it should be quick. */
const STOP_LIMIT_MS = 10_000;
const POLL_EVERY_MS = 200;

async function freePort(): Promise<number> {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  if (!address || typeof address === "string") throw new Error("no free port");
  return address.port;
}

async function waitForHealth(port: number, child: { exitCode: number | null }): Promise<void> {
  const deadline = Date.now() + START_LIMIT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
  }
  throw new Error("server did not answer /health in time");
}

test("the started server closes and exits 0 on SIGTERM", async () => {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ["--import", "../../scripts/legacy-env-guard-preload.mjs", "--import", "tsx", "src/server.ts"],
    {
      cwd: API_PACKAGE_ROOT,
      env: { ...process.env, NODE_ENV: "test", PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  try {
    await waitForHealth(port, child);
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      exited,
      new Promise<"too slow">(
        (resolve) => (timer = setTimeout(() => resolve("too slow"), STOP_LIMIT_MS)),
      ),
    ]);
    clearTimeout(timer);
    assert.notEqual(result, "too slow", output);
    const [code, signal] = result as [number | null, NodeJS.Signals | null];
    // Ended by its own exit, not by the signal's default action.
    assert.equal(signal, null, output);
    assert.equal(code, EXIT_CLEAN, output);
    assert.match(output, /server closed; exiting/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
});
