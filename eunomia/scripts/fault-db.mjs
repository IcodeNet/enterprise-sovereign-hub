/**
 * A database fault test of the Eunomia API (E11, item 3 of section 4 in
 * docs/industrialisation/19-e11-resilience-inventory.md).
 *
 *   node scripts/fault-db.mjs                    # both faults, each held for 40 s
 *   node scripts/fault-db.mjs --faults freeze --hold 30
 *   node scripts/fault-db.mjs --help
 *
 * What it does, in order:
 *
 * 1. Refuses to run if a model key is set, as the load script does, so a run
 *    can never spend money; the API gets every model key empty as well.
 * 2. Starts its own throwaway PostgreSQL under the system's temporary folder
 *    on a free port (never the shared development database on port 5433; this
 *    script takes no --database-url, because it stops and freezes the database
 *    it uses), then starts the API offline against it.
 * 3. Sends light, steady traffic: one chat turn every quarter of a second,
 *    without waiting for the one before, and asks /ready every tenth of a
 *    second, recording when each answer came back and with which code.
 * 4. Runs each fault after a few seconds of normal traffic:
 *    - stop: shuts the database down (pg_ctl's "fast" stop, which ends open
 *      sessions at once), holds it down, then starts it again;
 *    - freeze: pauses the database without closing anything, which is what a
 *      database that hangs looks like from outside. It sends SIGSTOP (an
 *      operating-system signal that pauses a process where it stands; the
 *      process cannot catch or ignore it) to the database's main process (the
 *      "postmaster", which accepts new connections) and then to each of its
 *      child processes (the "backends" serving each open connection, and its
 *      helpers). Connections stay open but nothing answers. After the hold it
 *      sends SIGCONT (the signal that lets a paused process carry on).
 * 5. For each fault, records how long /ready took to answer 503, the error rate
 *    and reply codes of the turns sent during the fault, whether those turns
 *    failed fast, failed slowly or hung (and how long they took), how long
 *    /ready took to answer 200 again after the database came back, and the
 *    first successful turn after that. It compares the two times with the
 *    draft targets of docs/industrialisation/20-e11-slo-draft.md, section 5,
 *    as a report only: the run never fails on them.
 * 6. Writes JSON and a short markdown table, with the conditions (commit, CPU
 *    count, Node version, timings), into load-results/ (not committed), and
 *    prints the table.
 * 7. Stops everything it started on success, on failure and on Ctrl+C. A
 *    frozen database is always sent SIGCONT first, before anything is stopped,
 *    so no paused process is ever left behind.
 *
 * Only processes this run started are ever signalled: the postmaster is read
 * from this run's own data folder (postmaster.pid), and refused unless its
 * command line names that folder. CI does not run the faults; only the unit
 * tests of the pure parts (scripts/fault-db.test.mjs) run there.
 */
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import {
  TURN_MESSAGES,
  WORKSPACE,
  assertOfflineEnv,
  createCleanups,
  gitConditions,
  machineConditions,
  percentile,
  roundTo,
  startApi,
  startThrowawayDatabase,
} from "./offline-harness.mjs";

/** The two faults, in the order they run. */
export const FAULTS = ["stop", "freeze"];
/**
 * How long each fault is held, in seconds. Longer than TURN_TIMEOUT_MS (25 s),
 * so a turn the database holds for the whole fault shows as hung rather than
 * as merely slow: a shorter hold caps every held turn's time at the hold
 * itself, which once made a 20 s hold look like a 20 s limit in the API.
 */
export const DEFAULT_HOLD_SECONDS = 40;
/** Seconds of normal traffic before each fault, so every fault starts from a working service. */
export const BASELINE_SECONDS = 5;
/** Seconds of traffic kept up after recovery, to see that it holds. */
export const SETTLE_SECONDS = 3;
/** One turn is sent every this many ms (4 a second): light, steady traffic, far below the 400+ a second measured in doc 19. */
export const TURN_INTERVAL_MS = 250;
/** /ready is asked again this many ms after each answer, so detection and recovery are timed to about a tenth of a second. */
export const READY_INTERVAL_MS = 100;
/**
 * How long one /ready poll waits for an answer: the same 2 s the API gives its
 * own optional-service probes (PROBE_TIMEOUT_MS). A poll with no answer by then
 * is recorded as "no answer", which a hosting platform would also treat as not ready.
 */
export const READY_PROBE_TIMEOUT_MS = 2_000;
/**
 * How long one turn may take before it counts as hung: the web app's 25-second
 * chat limit (DEFAULT_UPSTREAM_TIMEOUT_MS), above the API's 20-second turn
 * deadline, so a turn the API itself cuts off is still seen with its own reply.
 */
export const TURN_TIMEOUT_MS = 25_000;
/**
 * A failed turn that answered within this many ms "failed fast". One second:
 * twice the draft offline latency target (500 ms, doc 20 section 2), and about
 * where a person starts to notice the wait.
 */
export const FAST_FAIL_MS = 1_000;
/** How long to wait for recovery after the database is back before giving up on that fault. */
export const RECOVERY_LIMIT_SECONDS = 120;
/**
 * The draft targets this run is compared with (doc 20, section 5; DRAFT, not
 * approved): /ready must answer 503 within 10 s of the database going away,
 * and 200 again within 50 s of it accepting connections again.
 */
export const DRAFT_TARGETS = { detectionSeconds: 10, recoverySeconds: 50 };
/** Where results go, relative to eunomia/; listed in .gitignore. */
export const DEFAULT_OUT_DIR = "load-results";

export const USAGE = `Usage: node scripts/fault-db.mjs [options]

  --faults <list>     Which faults to run, comma-separated, in this order: ${FAULTS.join(",")}
                      (default both). stop = shut the database down and start it again;
                      freeze = pause it with SIGSTOP and resume it with SIGCONT.
  --hold <seconds>    How long each fault lasts (default ${DEFAULT_HOLD_SECONDS})
  --out <dir>         Folder for the JSON and markdown results, relative to eunomia/ unless
                      absolute (default ${DEFAULT_OUT_DIR}/)
  --pg-bin <dir>      Folder holding initdb and pg_ctl (default: pg_config --bindir)
  --help              Show this text

The script always starts its own throwaway database and never touches the
shared development database on port 5433. Model keys must be empty.`;

const VALUE_FLAGS = ["--faults", "--hold", "--out", "--pg-bin"];

/** Reads the command line; throws with a plain message on anything it does not know. */
export function parseArgs(argv) {
  const options = {
    faults: [...FAULTS],
    holdSeconds: DEFAULT_HOLD_SECONDS,
    outDir: DEFAULT_OUT_DIR,
    pgBinDir: null,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") {
      options.help = true;
      continue;
    }
    if (flag === "--database-url") {
      throw new Error(
        "--database-url is not accepted: this script stops and freezes its database, " +
          "so it only ever uses a throwaway one it starts itself",
      );
    }
    if (!VALUE_FLAGS.includes(flag)) throw new Error(`unknown option ${flag}`);
    const value = argv[index + 1];
    if (value === undefined || value.trim() === "" || value.startsWith("--")) {
      throw new Error(`${flag} needs a value`);
    }
    index += 1;
    switch (flag) {
      case "--faults": {
        const chosen = value.split(",").map((part) => part.trim());
        for (const fault of chosen) {
          if (!FAULTS.includes(fault)) {
            throw new Error(`--faults: unknown fault "${fault}" (known: ${FAULTS.join(", ")})`);
          }
        }
        // Always in the documented order, each once.
        options.faults = FAULTS.filter((fault) => chosen.includes(fault));
        break;
      }
      case "--hold": {
        const hold = Number(value);
        if (!Number.isInteger(hold) || hold < 1) {
          throw new Error(`--hold must be a whole number of at least 1, not "${value}"`);
        }
        options.holdSeconds = hold;
        break;
      }
      case "--out":
        options.outDir = value;
        break;
      case "--pg-bin":
        options.pgBinDir = value;
        break;
      default:
        throw new Error(`unknown option ${flag}`); // unreachable: VALUE_FLAGS is checked above
    }
  }
  return options;
}

/**
 * Reads the process id and parent process id from a /proc/<pid>/stat line.
 * The second field, the program name, is in brackets and may itself hold
 * spaces or brackets, so the fields are read after the last ")".
 */
export function parseProcStat(text) {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const fields = text.slice(close + 2).split(" ");
  const ppid = Number(fields[1]);
  if (!Number.isInteger(pid) || !Number.isInteger(ppid)) return null;
  return { pid, state: fields[0], ppid };
}

/** The ids of the direct children of `parentPid`, from parsed /proc stat lines. */
export function childrenOf(parentPid, stats) {
  return stats.filter((stat) => stat && stat.ppid === parentPid).map((stat) => stat.pid);
}

/**
 * The postmaster's process id from the first line of a postmaster.pid file,
 * checked against its command line (/proc/<pid>/cmdline, whose arguments are
 * separated by NUL characters): it must be a postgres program and must name
 * this run's data folder exactly. Anything else is refused, so a stale file
 * or a reused process id can never point a signal at another server, such as
 * the shared development database.
 */
export function ownPostmasterPid(pidFileText, cmdline, dataDir) {
  const pid = Number(pidFileText.split("\n")[0]?.trim());
  if (!Number.isInteger(pid) || pid <= 1) {
    throw new Error("postmaster.pid does not start with a process id");
  }
  const args = cmdline.split("\0").filter(Boolean);
  const program = args[0] ?? "";
  if (!/(^|\/)postgres$/.test(program) || !args.includes(dataDir)) {
    throw new Error(
      `process ${pid} is not the postgres server for ${dataDir}; refusing to signal it`,
    );
  }
  return pid;
}

/** The checks a /ready answer reports as failing (any value that does not start with "ok"). */
export function failingChecks(body) {
  const checks = body && typeof body === "object" ? body.checks : null;
  if (!checks || typeof checks !== "object") return [];
  return Object.entries(checks)
    .filter(([, value]) => typeof value !== "string" || !value.startsWith("ok"))
    .map(([name]) => name);
}

function isServed(turn) {
  return turn.status !== null && turn.status >= 200 && turn.status < 300;
}

/**
 * Sums up a group of turns. Each turn is { sentAt, endedAt, status, error }:
 * times in ms from the start of the run, status the HTTP code or null when
 * there was no reply, error "timeout" (no reply within TURN_TIMEOUT_MS) or
 * "connection" (refused or reset). A turn failed when it was not 2xx.
 *
 * behaviour says how the turns went: "hang" (some got no reply within
 * TURN_TIMEOUT_MS); "fail fast" (every failed turn answered within
 * FAST_FAIL_MS); "fail slowly" (every failed turn answered, some after
 * longer); "served slowly" (none failed, but some took longer than
 * FAST_FAIL_MS, for example held by a paused database and answered once it
 * resumed); "no failures" (none failed and none was slow).
 */
export function summariseTurns(turns) {
  const statusCounts = {};
  const failedDurations = [];
  const durations = [];
  let failed = 0;
  let hung = 0;
  for (const turn of turns) {
    const key =
      turn.status === null ? `no reply (${turn.error ?? "unknown"})` : String(turn.status);
    statusCounts[key] = (statusCounts[key] ?? 0) + 1;
    durations.push(turn.endedAt - turn.sentAt);
    if (!isServed(turn)) {
      failed += 1;
      failedDurations.push(turn.endedAt - turn.sentAt);
      if (turn.error === "timeout") hung += 1;
    }
  }
  failedDurations.sort((a, b) => a - b);
  durations.sort((a, b) => a - b);
  let behaviour = durations.at(-1) > FAST_FAIL_MS ? "served slowly" : "no failures";
  if (hung > 0) behaviour = "hang";
  else if (failed > 0)
    behaviour = failedDurations.at(-1) <= FAST_FAIL_MS ? "fail fast" : "fail slowly";
  return {
    turns: turns.length,
    failed,
    hung,
    errorRate: turns.length === 0 ? null : roundTo(failed / turns.length, 4),
    statusCounts,
    behaviour,
    durationMs: {
      p50: roundTo(percentile(durations, 50), 1),
      p95: roundTo(percentile(durations, 95), 1),
      max: roundTo(durations.at(-1) ?? null, 1),
    },
    failedDurationMs: {
      p50: roundTo(percentile(failedDurations, 50), 1),
      p95: roundTo(percentile(failedDurations, 95), 1),
      max: roundTo(failedDurations.at(-1) ?? null, 1),
    },
  };
}

function seconds(ms) {
  return ms === null ? null : roundTo(ms / 1000, 2);
}

/**
 * Works out one fault's numbers from what was recorded.
 *
 * - faultAt: when the fault began (the stop command sent, or SIGSTOP sent).
 * - restoredAt: when the database was back (the start command returned,
 *   meaning it accepts connections again; or SIGCONT sent).
 * - readyChecks: every /ready poll, { sentAt, endedAt, status, failing }.
 * - turns: every turn of the run.
 */
export function analyseFault({ fault, faultAt, restoredAt, readyChecks, turns }) {
  const firstNotReady = readyChecks.find(
    (check) => check.endedAt >= faultAt && check.status === 503,
  );
  const firstNoAnswer = readyChecks.find(
    (check) => check.endedAt >= faultAt && check.endedAt < restoredAt && check.status === null,
  );
  const firstReadyAgain = readyChecks.find(
    (check) => check.endedAt >= restoredAt && check.status === 200,
  );
  const duringFault = turns.filter((turn) => turn.sentAt >= faultAt && turn.sentAt < restoredAt);
  const recoveredAt = firstReadyAgain?.endedAt ?? null;
  const whileRecovering = turns.filter(
    (turn) => turn.sentAt >= restoredAt && (recoveredAt === null || turn.sentAt < recoveredAt),
  );
  const firstGoodTurn = turns
    .filter((turn) => turn.endedAt >= restoredAt && isServed(turn))
    .sort((a, b) => a.endedAt - b.endedAt)[0];
  return {
    fault,
    heldSeconds: seconds(restoredAt - faultAt),
    detection: {
      seconds:
        firstNotReady && firstNotReady.endedAt < restoredAt
          ? seconds(firstNotReady.endedAt - faultAt)
          : null,
      failingChecks: firstNotReady?.failing ?? [],
      firstNoAnswerSeconds: firstNoAnswer ? seconds(firstNoAnswer.endedAt - faultAt) : null,
      readyPollsWithNoAnswer: readyChecks.filter(
        (check) => check.endedAt >= faultAt && check.endedAt < restoredAt && check.status === null,
      ).length,
    },
    duringFault: summariseTurns(duringFault),
    whileRecovering: summariseTurns(whileRecovering),
    recovery: {
      seconds: recoveredAt === null ? null : seconds(recoveredAt - restoredAt),
    },
    firstSuccessfulTurn: firstGoodTurn
      ? {
          secondsAfterRestore: seconds(firstGoodTurn.endedAt - restoredAt),
          tookMs: roundTo(firstGoodTurn.endedAt - firstGoodTurn.sentAt, 1),
          sentBeforeRestore: firstGoodTurn.sentAt < restoredAt,
        }
      : null,
  };
}

function verdict(value, limit) {
  if (value === null) return "not seen";
  return value <= limit ? "within" : "over";
}

/** "within", "over" or "not seen" for each draft target; a report only, never a failure. */
export function compareWithTargets(result, targets = DRAFT_TARGETS) {
  return {
    detection: verdict(result.detection.seconds, targets.detectionSeconds),
    recovery: verdict(result.recovery.seconds, targets.recoverySeconds),
  };
}

function cell(value, suffix = "") {
  return value === null || value === undefined ? "n/a" : `${value}${suffix}`;
}

function codes(statusCounts) {
  const entries = Object.entries(statusCounts);
  return entries.length === 0
    ? "none"
    : entries.map(([code, count]) => `${code} ×${count}`).join(", ");
}

/** The short markdown table for a run, with its conditions under it. */
export function renderMarkdown(report) {
  const { conditions, faults } = report;
  const lines = [
    `| Fault | \`/ready\` 503 after | Turns during fault | Error rate | Reply codes | Turns took (median / slowest) | Turns were | \`/ready\` 200 again after | First good turn after | Detection (target ${DRAFT_TARGETS.detectionSeconds} s) | Recovery (target ${DRAFT_TARGETS.recoverySeconds} s) | API process |`,
    "|-------|---------------------|--------------------|------------|-------------|-------------------------------|------------|---------------------------|-----------------------|-------------------------|------------------------|-------------|",
  ];
  for (const result of faults) {
    const during = result.duringFault;
    const errorRate = during.errorRate === null ? "n/a" : `${roundTo(during.errorRate * 100, 1)}%`;
    lines.push(
      `| ${result.fault} | ${cell(result.detection.seconds, " s")} | ${during.turns} | ${errorRate} | ` +
        `${codes(during.statusCounts)} | ${cell(during.durationMs.p50, " ms")} / ${cell(during.durationMs.max, " ms")} | ` +
        `${during.behaviour} | ${cell(result.recovery.seconds, " s")} | ` +
        `${cell(result.firstSuccessfulTurn?.secondsAfterRestore, " s")} | ` +
        `${result.targets.detection} | ${result.targets.recovery} | ${result.apiExited ? "exited (crashed)" : "kept running"} |`,
    );
  }
  lines.push(
    "",
    `Conditions: commit ${conditions.commit}${conditions.workingTreeClean ? "" : " (with uncommitted changes)"}, ` +
      `${conditions.cpuCount} CPUs (${conditions.cpuModel}), ${conditions.totalMemoryGb} GB memory, ` +
      `${conditions.platform}, Node.js ${conditions.nodeVersion}, ${conditions.postgres}; ` +
      `each fault held ${conditions.holdSeconds} s after ${conditions.baselineSeconds} s of normal traffic; ` +
      `one turn every ${conditions.turnIntervalMs} ms, /ready polled every ${conditions.readyIntervalMs} ms ` +
      `(${conditions.readyProbeTimeoutMs} ms limit per poll); a turn with no reply in ${conditions.turnTimeoutMs} ms counts as hung; ` +
      `model keys empty (offline turns only). Targets are doc 20's DRAFT, not approved; a report, not a pass or fail.`,
  );
  for (const result of faults.filter((entry) => entry.apiExited)) {
    const exit = result.apiExited;
    lines.push(
      "",
      `**"${result.fault}": the API process exited by itself** ${cell(exit.secondsAfterFaultBegan, " s")} after the fault began ` +
        `(exit code ${exit.code}, signal ${exit.signal}); from then on its turns and /ready polls got no reply, so its ` +
        "detection and recovery times are not measured. Each fault starts a fresh API, so the other faults are unaffected.",
    );
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Everything below starts, signals or stops processes; it is exercised by running the script.
// ---------------------------------------------------------------------------

const cleanups = createCleanups();
/** Database processes this run has paused; every one gets SIGCONT before anything is stopped. */
const frozen = new Set();

function thawAll() {
  for (const pid of [...frozen].reverse()) {
    try {
      process.kill(pid, "SIGCONT");
    } catch (error) {
      if (error.code !== "ESRCH") throw error; // ESRCH: the process is already gone
    }
    frozen.delete(pid);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const startedAtMs = performance.now();
const now = () => performance.now() - startedAtMs;

function readProcStats() {
  const stats = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      stats.push(parseProcStat(readFileSync(`/proc/${entry}/stat`, "utf-8")));
    } catch {
      // the process ended while the list was read
    }
  }
  return stats;
}

/** Pauses this run's database: the postmaster first, so it starts no new child meanwhile, then its children. */
function freezeDatabase(dataDir) {
  const pidFileText = readFileSync(join(dataDir, "postmaster.pid"), "utf-8");
  const claimedPid = pidFileText.split("\n")[0].trim();
  if (!/^\d+$/.test(claimedPid)) throw new Error("postmaster.pid does not start with a process id");
  const pid = ownPostmasterPid(
    pidFileText,
    readFileSync(`/proc/${claimedPid}/cmdline`, "utf-8"),
    dataDir,
  );
  frozen.add(pid);
  process.kill(pid, "SIGSTOP");
  for (const child of childrenOf(pid, readProcStats())) {
    frozen.add(child);
    process.kill(child, "SIGSTOP");
  }
  return frozen.size;
}

/** Light steady traffic: one turn every TURN_INTERVAL_MS, never waiting for the one before. */
function startTraffic(api) {
  const turns = [];
  const inFlight = new Set();
  let index = 0;
  const send = () => {
    const message = TURN_MESSAGES[index % TURN_MESSAGES.length];
    index += 1;
    const turn = { sentAt: now(), endedAt: null, status: null, error: null };
    const request = fetch(`${api.baseUrl}/v1/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${api.token}` },
      body: JSON.stringify({ message }),
      signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
    })
      .then(async (response) => {
        await response.arrayBuffer();
        turn.status = response.status;
      })
      .catch((error) => {
        turn.error = error.name === "TimeoutError" ? "timeout" : "connection";
      })
      .finally(() => {
        turn.endedAt = now();
        turns.push(turn);
        inFlight.delete(request);
      });
    inFlight.add(request);
  };
  const timer = setInterval(send, TURN_INTERVAL_MS);
  return {
    turns,
    async stop() {
      clearInterval(timer);
      await Promise.all(inFlight);
    },
  };
}

/** Asks /ready again READY_INTERVAL_MS after each answer, each poll limited to READY_PROBE_TIMEOUT_MS. */
function startReadyPolls(api) {
  const checks = [];
  const state = { running: true };
  const loop = (async () => {
    while (state.running) {
      const check = { sentAt: now(), endedAt: null, status: null, failing: [] };
      try {
        const response = await fetch(`${api.baseUrl}/ready`, {
          signal: AbortSignal.timeout(READY_PROBE_TIMEOUT_MS),
        });
        check.status = response.status;
        check.failing = failingChecks(await response.json().catch(() => null));
      } catch {
        // no answer in time, or refused: status stays null
      }
      check.endedAt = now();
      checks.push(check);
      await sleep(READY_INTERVAL_MS);
    }
  })();
  return {
    checks,
    async stop() {
      state.running = false;
      await loop;
    },
  };
}

/** Seconds from the start of the fault to the API's own exit, or null if it kept running. */
export function describeApiExit(exit, faultAt) {
  if (exit.at === null) return null;
  return {
    secondsAfterFaultBegan: exit.at >= faultAt ? seconds(exit.at - faultAt) : null,
    code: exit.code,
    signal: exit.signal,
  };
}

async function waitForRecovery(api, traffic, polls, restoredAt) {
  const limit = restoredAt + RECOVERY_LIMIT_SECONDS * 1000;
  while (now() < limit && api.exit.at === null) {
    const ready = polls.checks.some((check) => check.endedAt >= restoredAt && check.status === 200);
    const served = traffic.turns.some(
      (turn) => turn.endedAt >= restoredAt && turn.status >= 200 && turn.status < 300,
    );
    if (ready && served) return true;
    await sleep(READY_INTERVAL_MS);
  }
  return false;
}

/**
 * One fault, against a fresh API (so an API that crashes in one fault does
 * not spoil the next): start the API, send traffic, break the database, bring
 * it back, wait for recovery, stop the API, and sum up what was recorded.
 */
async function runFault(fault, database, holdSeconds, isStopping) {
  console.log(`Fault "${fault}": starting a fresh API`);
  const api = await startApi(database.url, null, cleanups);
  api.exit = { at: null, code: null, signal: null };
  api.child.once("exit", (code, signal) => {
    api.exit = { at: now(), code, signal };
    if (!isStopping())
      console.error(`  the API process exited by itself (code ${code}, signal ${signal})`);
  });
  const traffic = startTraffic(api);
  const polls = startReadyPolls(api);
  const stopWatching = async () => {
    await polls.stop();
    await traffic.stop();
  };
  cleanups.add({ name: `the "${fault}" traffic`, sync: () => {}, async: stopWatching });

  console.log(`  ${BASELINE_SECONDS} s of normal traffic first`);
  await sleep(BASELINE_SECONDS * 1000);
  const faultAt = now();
  let restoredAt;
  if (fault === "stop") {
    await database.stopAsync();
    console.log(`  database stopped; holding ${holdSeconds} s`);
    await sleep(holdSeconds * 1000);
    await database.startAsync();
    restoredAt = now();
    console.log("  database started again and accepting connections");
  } else {
    try {
      const count = freezeDatabase(database.dataDir);
      console.log(`  ${count} database processes paused with SIGSTOP; holding ${holdSeconds} s`);
      await sleep(holdSeconds * 1000);
    } finally {
      thawAll();
    }
    restoredAt = now();
    console.log("  database processes resumed with SIGCONT");
  }
  let recovered = false;
  if (api.exit.at === null) {
    recovered = await waitForRecovery(api, traffic, polls, restoredAt);
    console.log(
      recovered
        ? `  recovered; ${SETTLE_SECONDS} s more traffic`
        : `  not recovered within ${RECOVERY_LIMIT_SECONDS} s`,
    );
    await sleep(SETTLE_SECONDS * 1000);
  } else {
    console.error("  the API process has exited; not waiting for recovery");
  }
  await stopWatching();
  const exit = api.exit;
  const stderrTail = api.stderrTail();
  await api.stop();

  const result = analyseFault({
    fault,
    faultAt,
    restoredAt,
    readyChecks: polls.checks,
    turns: traffic.turns,
  });
  const apiExited = describeApiExit(exit, faultAt);
  if (apiExited) apiExited.stderrTail = stderrTail;
  return {
    ...result,
    recoveredWithinLimit: recovered,
    apiExited,
    targets: compareWithTargets(result),
  };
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
  if (process.platform !== "linux") {
    console.error(
      "This script reads /proc to find the database's processes, so it runs on Linux only.",
    );
    process.exit(2);
  }

  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      thawAll(); // first, whatever else happens
      if (stopping) {
        cleanups.sync();
        process.exit(130);
      }
      stopping = true;
      console.error(`\n${signal}: resuming the database, stopping the API and the database...`);
      cleanups.run().finally(() => process.exit(130));
    });
  }
  process.on("exit", () => {
    thawAll();
    cleanups.sync();
  });

  const startedAt = new Date();
  const database = await startThrowawayDatabase(options.pgBinDir, cleanups, {
    folderPrefix: "eunomia-fault-",
  });
  // Added after the database, so it runs before the database is stopped (newest first).
  cleanups.add({ name: "the paused database processes", sync: thawAll });

  const faults = [];
  for (const fault of options.faults) {
    if (stopping) return;
    faults.push(await runFault(fault, database, options.holdSeconds, () => stopping));
  }
  if (stopping) return;

  const report = {
    schema: "eunomia-fault-db/v1",
    conditions: {
      ...gitConditions(),
      ...machineConditions(),
      postgres: database.description,
      holdSeconds: options.holdSeconds,
      baselineSeconds: BASELINE_SECONDS,
      settleSeconds: SETTLE_SECONDS,
      turnIntervalMs: TURN_INTERVAL_MS,
      readyIntervalMs: READY_INTERVAL_MS,
      readyProbeTimeoutMs: READY_PROBE_TIMEOUT_MS,
      turnTimeoutMs: TURN_TIMEOUT_MS,
      fastFailMs: FAST_FAIL_MS,
      recoveryLimitSeconds: RECOVERY_LIMIT_SECONDS,
      draftTargets: DRAFT_TARGETS,
      messages: TURN_MESSAGES,
      modelKeys: "empty (offline turns only)",
      apiPerFault: "a fresh API process for each fault, against the same throwaway database",
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
    },
    faults,
  };
  const markdown = renderMarkdown(report);
  const outDir = resolvePath(WORKSPACE, options.outDir);
  mkdirSync(outDir, { recursive: true });
  const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
  const jsonPath = join(outDir, `fault-db-${stamp}.json`);
  const markdownPath = join(outDir, `fault-db-${stamp}.md`);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(markdownPath, markdown);
  const printable = faults.map(({ apiExited, ...rest }) => ({
    ...rest,
    apiExited: apiExited && { ...apiExited, stderrTail: "(in the JSON file)" },
  }));
  console.log(
    `\n${JSON.stringify(printable, null, 2)}\n\n${markdown}\nWritten: ${jsonPath}\n         ${markdownPath}`,
  );
  for (const result of faults.filter((entry) => entry.apiExited)) {
    // Not a missed target but a measurement that could not finish: say so in the exit code.
    console.error(
      `\nThe API exited during "${result.fault}". Its last error output:\n${result.apiExited.stderrTail}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then(() => cleanups.run())
    .catch(async (error) => {
      thawAll();
      console.error(error instanceof Error ? error.message : error);
      await cleanups.run();
      process.exitCode = 1;
    });
}
