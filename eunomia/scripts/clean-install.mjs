/**
 * The clean-install check (E12, item 9 of section 4 in
 * docs/industrialisation/22-e12-packaging-inventory.md): the getting-started
 * trial of that document's section 2, repeated by a script on every pull request.
 *
 *   node scripts/clean-install.mjs              # check the current commit (HEAD)
 *   node scripts/clean-install.mjs --ref main   # check another commit, branch or tag
 *   node scripts/clean-install.mjs --help
 *   pnpm clean-install:check                    # the same, through pnpm
 *
 * (Not `pnpm clean-install`: pnpm reads that as its own `pnpm ci`, which
 * deletes node_modules and installs again, and never reaches this script.)
 *
 * What it does, in order:
 *
 * 1. Refuses to run if a model key (OPENAI_API_KEY, AZURE_OPENAI_API_KEY,
 *    ANTHROPIC_API_KEY) is set in the shell, so the check can never spend money.
 *    Every command it starts gets those keys empty, and none of them gets the
 *    shell's EUNOMIA_DATABASE_URL or PG* settings (the addresses of a database),
 *    so nothing here can reach the shared development database.
 * 2. Makes a fresh checkout of the commit: a git worktree (a second, separate
 *    copy of the repository's files) in a new folder under the system's
 *    temporary folder. Only what git tracks is in it: no node_modules, no
 *    build output, no .env file and none of your uncommitted changes.
 * 3. Installs there with `pnpm install --frozen-lockfile`, which fails instead
 *    of changing pnpm-lock.yaml if the lockfile is out of step with the
 *    package.json files.
 * 4. Builds there with `pnpm build` (the whole workspace, as the README says).
 * 5. Starts a throwaway PostgreSQL, and the fresh checkout's API on it,
 *    offline, with the same code the load and fault scripts use
 *    (scripts/offline-harness.mjs, loaded from the fresh checkout, so it is the
 *    fresh copy that runs), and waits for /ready to say it is ready with every
 *    store in the database.
 * 6. Makes a platform key and grants it the demo customer, with the
 *    `platform-key` tool, as a partner would (docs/partner-quick-start.md,
 *    step 2). The key's secret is kept in memory only and never printed.
 * 7. Runs the partner example (examples/partner-chat, item 7) against that API
 *    with the key, and checks that it exits 0, that the reply was served and
 *    that it printed a trace id.
 * 8. Prints how long each step took (and writes the same table to the GitHub
 *    step summary in CI), then stops everything it started, on success, on
 *    failure and on Ctrl+C or SIGTERM: any command still running (install,
 *    build, platform-key, the example, each with everything it started, and
 *    waited for), the API, the database, and last the fresh checkout. Only
 *    then does it say whether the check passed. If anything could not be
 *    stopped or removed it says so, with what was left (a database that did
 *    not stop keeps its folder, which holds its process id), and exits 1 even
 *    if the check itself passed.
 *
 * Needs git, pnpm (through corepack) and PostgreSQL's server programs (initdb
 * and pg_ctl, found with pg_config or given with --pg-bin). No Docker and no
 * network beyond the package registry for the install. Only its pure parts are
 * unit-tested (scripts/clean-install.test.mjs, in `pnpm test`); "Eunomia
 * checks" runs the whole script as its own step.
 */
import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LOAD_CUSTOMER_ID,
  MODEL_KEY_NAMES,
  WORKSPACE,
  assertOfflineEnv,
  createCleanups,
  run,
} from "./offline-harness.mjs";

/** The partner the check's key acts for; a made-up id, only ever in the throwaway database. */
export const CHECK_PARTNER_ID = "clean-install-check";
/** The name recorded with the check's key (what `platform-key list` would show). */
export const CHECK_KEY_NAME = "clean-install check";
/** The demo customer the example talks for (examples/partner-chat/src/main.ts). */
export const CHECK_CUSTOMER_ID = LOAD_CUSTOMER_ID;
/** The install command. --frozen-lockfile is the point: the lockfile must already be right. */
export const INSTALL_ARGS = ["install", "--frozen-lockfile"];
/** The build command, the same as the README's and CI's. */
export const BUILD_ARGS = ["build"];
/**
 * How long a running command (install, build, platform-key, the example) gets
 * to stop after SIGTERM before its process group is killed.
 */
export const COMMAND_STOP_WAIT_MS = 10_000;
/** The three stores /ready reports; each must say it lives in the database. */
export const DATABASE_STORES = ["auditStore", "approvalStore", "traceStore"];
/**
 * Settings never passed on from the shell to a command this script starts:
 * a database address could point at the shared development database.
 */
const DROPPED_SETTINGS = /^(EUNOMIA_DATABASE_URL|PG[A-Z_]*|DATABASE_URL|NODE_OPTIONS)$/;

export const USAGE = `Usage: node scripts/clean-install.mjs [options]

  --ref <commit>   The commit, branch or tag to check out fresh (default HEAD,
                   the current commit; uncommitted changes are never included)
  --pg-bin <dir>   Folder holding initdb and pg_ctl (default: pg_config --bindir)
  --help           Show this text

Model keys (${MODEL_KEY_NAMES.join(", ")}) must be empty; the script refuses to run otherwise.`;

/** Reads the command line; throws with a plain message on anything it does not know. */
export function parseArgs(argv) {
  const options = { ref: "HEAD", pgBinDir: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") {
      options.help = true;
      continue;
    }
    if (flag !== "--ref" && flag !== "--pg-bin") throw new Error(`unknown option ${flag}`);
    const value = argv[index + 1];
    if (value === undefined || value.trim() === "" || value.startsWith("-")) {
      throw new Error(`${flag} needs a value`);
    }
    index += 1;
    if (flag === "--ref") options.ref = value.trim();
    else options.pgBinDir = value;
  }
  return options;
}

/**
 * The environment for a command this script starts: the shell's, without any
 * database address or NODE_OPTIONS, with every model key set empty, plus `extra`.
 */
export function childEnvironment(sourceEnv, extra = {}) {
  const env = {};
  for (const [name, value] of Object.entries(sourceEnv)) {
    if (!DROPPED_SETTINGS.test(name) && value !== undefined) env[name] = value;
  }
  for (const name of MODEL_KEY_NAMES) env[name] = "";
  return { ...env, ...extra };
}

/**
 * The key id and secret from what `platform-key create` prints
 * ("Key id: ..." and "Secret (shown once, store it now): ...").
 * Throws, without repeating the output (it holds the secret), if either is missing.
 */
export function parseCreatedKey(stdout) {
  const keyId = /^Key id: (\S+)\s*$/m.exec(stdout)?.[1];
  const secret = /^Secret \(shown once, store it now\): (\S+)\s*$/m.exec(stdout)?.[1];
  if (!keyId || !secret) {
    throw new Error(
      "platform-key create did not print a key id and a secret in the expected form " +
        '("Key id: ..." and "Secret (shown once, store it now): ..."); has its output changed?',
    );
  }
  return { keyId, secret };
}

/**
 * What is wrong with a /ready answer, as a list of plain sentences (empty when
 * nothing is): it must say ready, and the audit, approval and trace stores
 * must each be in the database, not in files, so the check really used one.
 */
export function readyProblems(body) {
  if (body === null || typeof body !== "object") return ["/ready did not answer JSON"];
  const problems = [];
  if (body.ready !== true) problems.push("/ready did not say ready: true");
  for (const store of DATABASE_STORES) {
    const check = body.checks?.[store];
    if (typeof check !== "string" || !check.startsWith("ok") || !check.includes("database")) {
      problems.push(`/ready's ${store} is "${check ?? "missing"}", not ok in the database`);
    }
  }
  return problems;
}

/**
 * Reads what the example printed (examples/partner-chat/src/main.ts):
 * "outcome: <outcome> | intent: <intent>", the reply, then "trace id: <id>".
 * Throws unless the reply was served and a trace id was printed.
 */
export function checkExampleOutput(stdout) {
  const outcomeLine = /^outcome: (\S+) \| intent: (\S+)\s*$/m.exec(stdout);
  const traceId = /^trace id: (\S+)\s*$/m.exec(stdout)?.[1];
  if (!outcomeLine) throw new Error('the example printed no "outcome: ... | intent: ..." line');
  const [, outcome, intent] = outcomeLine;
  if (outcome !== "reply_served") {
    throw new Error(`the example's reply was "${outcome}", not reply_served`);
  }
  if (!traceId) throw new Error('the example printed no "trace id: ..." line');
  return { outcome, intent, traceId };
}

/** Seconds with one decimal place, from milliseconds. */
export function seconds(ms) {
  return `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
}

/** The markdown table of steps and their times, with the total and the conditions under it. */
export function renderSummary({ steps, commit, conditions }) {
  const total = steps.reduce((sum, step) => sum + step.ms, 0);
  const lines = [
    "### Clean-install check",
    "",
    "| Step | Time |",
    "|------|------|",
    ...steps.map((step) => `| ${step.name} | ${seconds(step.ms)} |`),
    `| **Total** | **${seconds(total)}** |`,
    "",
    `Commit ${commit}, checked out fresh; ${conditions}.`,
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * What to print once everything has been stopped: the check's own result, and
 * whether the teardown left anything behind. A teardown failure makes the run
 * fail (exit code 1) even when the check passed, so a database or a process
 * left running is never hidden behind a "passed".
 */
export function finalReport({ checkPassed, teardownFailures }) {
  const lines = [];
  if (teardownFailures.length > 0) {
    lines.push(
      `Teardown failed: ${teardownFailures.length === 1 ? "one thing" : `${teardownFailures.length} things`} ` +
        "could not be stopped or removed, and may still be running or on disk:",
      ...teardownFailures.map((failure) => `- ${failure}`),
    );
  }
  if (checkPassed) {
    lines.push(
      teardownFailures.length > 0
        ? "Clean-install check passed, but its teardown failed (see above)."
        : "Clean-install check passed.",
    );
  }
  return {
    message: lines.join("\n"),
    exitCode: checkPassed && teardownFailures.length === 0 ? 0 : 1,
  };
}

// ---------------------------------------------------------------------------
// Everything below starts processes; it is exercised by running the script.
// ---------------------------------------------------------------------------

/**
 * Sends `signal` to every process in the group a command was started in (the
 * command and anything it started in turn, such as the build's own tools),
 * not only to the command itself. A group that has already gone is not an error.
 */
export function signalGroup(pid, signal, kill = process.kill) {
  try {
    // A negative id means "the whole process group" (POSIX).
    kill(-pid, signal);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    throw error;
  }
}

/**
 * Sends SIGKILL (the signal a program cannot ignore) to a command's process
 * group as soon as the command itself exits, whether it finished on its own
 * or was stopped: a program it started in the background, or one that ignores
 * SIGTERM, could otherwise outlive it. A group already gone ("no such
 * process", ESRCH) is not an error (issues #205 and #211's review).
 */
export function killGroupOnExit(child, kill = process.kill) {
  child.once("exit", () => {
    if (child.pid) signalGroup(child.pid, "SIGKILL", kill);
  });
}

/**
 * Stops a running command's whole process tree: SIGTERM to its group, then
 * SIGKILL if it has not exited within `waitMs`. Resolves once the command has
 * exited, so the folder it runs in can then be removed.
 *
 * A group this function signalled gets one more SIGKILL once the command has
 * exited, so nothing it started outlives the teardown. A command that had
 * already exited is left alone: `killGroupOnExit` sent its group a SIGKILL
 * when it exited. A group already gone (ESRCH) is not an error (issue #205).
 */
export async function stopCommandTree(
  child,
  exited,
  waitMs = COMMAND_STOP_WAIT_MS,
  kill = process.kill,
) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  signalGroup(child.pid, "SIGTERM", kill);
  const timer = setTimeout(() => signalGroup(child.pid, "SIGKILL", kill), waitMs);
  await exited;
  clearTimeout(timer);
  signalGroup(child.pid, "SIGKILL", kill);
}

const cleanups = createCleanups();

/**
 * Set once a Ctrl+C or a SIGTERM has started the teardown. The commands it
 * stops then fail on their way out ("pnpm build failed (SIGTERM)"), which is
 * expected, not the check failing, so that line is not printed (issue #205).
 */
const teardown = { started: false };

/** The line printed when the check fails, or null once the teardown has started. */
export function failureLine(error, teardownStarted) {
  if (teardownStarted) return null;
  return `\nClean-install check failed: ${error instanceof Error ? error.message : error}`;
}

/**
 * Runs a command to the end without blocking (so Ctrl+C still stops
 * everything). With `capture` its output is kept and returned, not shown;
 * otherwise it goes straight to this script's own output, for the CI log.
 *
 * The command gets a process group of its own (`detached`, without unref, so
 * the script still waits for it), and is registered with the cleanups while
 * it runs: a Ctrl+C or a SIGTERM sent to this script alone then stops the
 * command and everything it started, and waits for it, before the fresh
 * checkout it runs in is removed. Whenever the command exits, its group gets
 * a SIGKILL at once (`killGroupOnExit`), so nothing it started is left
 * running. The worktree's cleanup was registered
 * first, so it runs last. `cleanups` is this script's own list unless another
 * script (scripts/upgrade-check.mjs) passes its own.
 */
export function runCommand(
  command,
  args,
  { cwd, env, capture = false, cleanups: list = cleanups },
) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: process.platform !== "win32",
      stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
    });
    // First listener on "exit", so the group is killed before anything else
    // runs. Process groups are POSIX only (the command is not detached on Windows).
    if (process.platform !== "win32") killGroupOnExit(child);
    const exited = new Promise((done) => child.once("exit", done));
    const label = `${command} ${args.join(" ")}`;
    list.add({
      name: `the running command "${label}"`,
      sync: () => {
        if (child.exitCode === null && child.signalCode === null && child.pid) {
          signalGroup(child.pid, "SIGKILL");
        }
      },
      async: () => (child.pid ? stopCommandTree(child, exited) : undefined),
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr = (stderr + chunk).slice(-4_000)));
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve({ stdout, stderr });
      else {
        const error = new Error(`${label} failed (${signal ?? `exit code ${code}`})`);
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      }
    });
  });
}

/** Makes the fresh checkout and registers its removal; returns its eunomia/ folder. */
function freshCheckout(ref) {
  const repoRoot = run("git", ["rev-parse", "--show-toplevel"], { cwd: WORKSPACE });
  const commit = run("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: WORKSPACE });
  const folder = mkdtempSync(join(os.tmpdir(), "eunomia-clean-install-"));
  const checkout = join(folder, "checkout");
  cleanups.add({
    name: `the fresh checkout in ${folder}`,
    sync: () => {
      try {
        run("git", ["worktree", "remove", "--force", checkout], { cwd: repoRoot });
      } catch {
        // Not made yet, or already gone; the folder is removed below either way.
      } finally {
        rmSync(folder, { recursive: true, force: true });
        run("git", ["worktree", "prune"], { cwd: repoRoot });
      }
    },
  });
  // --detach: no branch is made or moved, so the main checkout's branches are untouched.
  run("git", ["worktree", "add", "--detach", checkout, commit], { cwd: repoRoot });
  return { commit, eunomiaDir: join(checkout, "eunomia") };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    assertOfflineEnv(process.env);
  } catch (error) {
    console.error(error.message);
    console.error(`\n${USAGE}`);
    process.exit(2);
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      if (teardown.started) {
        cleanups.sync();
        process.exit(130);
      }
      teardown.started = true;
      console.error(
        `\n${signal}: stopping any running command, the API and the database, removing the checkout...`,
      );
      // Each stop that fails is printed by the cleanups themselves.
      cleanups.run().finally(() => process.exit(130));
    });
  }
  process.on("exit", () => cleanups.sync());

  const steps = [];
  const timed = async (name, action) => {
    // After a Ctrl+C or SIGTERM nothing new starts (cleanups.add() also refuses).
    if (cleanups.stopping) throw new Error(`stopping: "${name}" was not started`);
    console.log(`\n== ${name}`);
    const startedAt = performance.now();
    const result = await action();
    steps.push({ name, ms: performance.now() - startedAt });
    return result;
  };

  const { commit, eunomiaDir } = await timed("Fresh checkout (git worktree)", () =>
    freshCheckout(options.ref),
  );
  console.log(`Checked out ${commit} into ${eunomiaDir}`);
  const env = childEnvironment(process.env);
  await timed("pnpm install --frozen-lockfile", () =>
    runCommand("pnpm", INSTALL_ARGS, { cwd: eunomiaDir, env }),
  );
  await timed("pnpm build", () => runCommand("pnpm", BUILD_ARGS, { cwd: eunomiaDir, env }));

  // The fresh checkout's own harness: its API folder is the fresh one, and it
  // loads pg-connection-string from the fresh install.
  const harness = await import(pathToFileURL(join(eunomiaDir, "scripts/offline-harness.mjs")).href);
  const database = await timed("Throwaway PostgreSQL", () =>
    harness.startThrowawayDatabase(options.pgBinDir, cleanups, {
      folderPrefix: "eunomia-clean-install-db-",
    }),
  );
  const api = await timed("API start, until /ready", async () => {
    const started = await harness.startApi(database.url, null, cleanups);
    const response = await fetch(`${started.baseUrl}/ready`);
    const problems = readyProblems(await response.json().catch(() => null));
    if (problems.length > 0) throw new Error(problems.join("\n"));
    return started;
  });

  const toolEnv = childEnvironment(process.env, { EUNOMIA_DATABASE_URL: database.url });
  const platformKey = (args) =>
    runCommand("pnpm", ["--silent", "--filter", "@eunomia/api", "platform-key", ...args], {
      cwd: eunomiaDir,
      env: toolEnv,
      capture: true,
    }).catch((error) => {
      // stderr only: stdout of `create` would hold the secret.
      throw new Error(`${error.message}\n${error.stderr}`, { cause: error });
    });
  const key = await timed("Platform key and customer grant", async () => {
    const created = parseCreatedKey(
      (await platformKey(["create", `--name=${CHECK_KEY_NAME}`, `--partner=${CHECK_PARTNER_ID}`]))
        .stdout,
    );
    console.log(`Made key ${created.keyId} for partner ${CHECK_PARTNER_ID} (secret not shown)`);
    const granted = await platformKey([
      "grant-customer",
      `--partner=${CHECK_PARTNER_ID}`,
      `--customer=${CHECK_CUSTOMER_ID}`,
    ]);
    console.log(granted.stdout.trim());
    return created;
  });

  await timed("Partner example (examples/partner-chat)", async () => {
    let output;
    try {
      output = await runCommand(
        "pnpm",
        ["--silent", "--filter", "@eunomia/example-partner-chat", "start"],
        {
          cwd: eunomiaDir,
          env: childEnvironment(process.env, {
            EUNOMIA_URL: api.baseUrl,
            EUNOMIA_PLATFORM_KEY: key.secret,
          }),
          capture: true,
        },
      );
    } catch (error) {
      throw new Error(
        `${error.message}\n${error.stdout}${error.stderr}\nThe API's last output:\n${api.stderrTail()}`,
        { cause: error },
      );
    }
    console.log(output.stdout.trim());
    const { traceId } = checkExampleOutput(output.stdout);
    console.log(`Reply served; trace id ${traceId}`);
  });

  const summary = renderSummary({
    steps,
    commit,
    conditions:
      `Node.js ${process.versions.node}, ${os.availableParallelism()} CPUs, ` +
      `${database.description}; model keys empty (offline turns only)`,
  });
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The result is printed only after everything has been stopped and removed.
  const finish = async (checkPassed) => {
    const { message, exitCode } = finalReport({
      checkPassed,
      teardownFailures: await cleanups.run(),
    });
    if (message) (exitCode === 0 ? console.log : console.error)(`\n${message}`);
    process.exitCode = exitCode;
  };
  main()
    .then(() => finish(true))
    .catch(async (error) => {
      const line = failureLine(error, teardown.started);
      if (line) console.error(line);
      await finish(false);
    });
}
