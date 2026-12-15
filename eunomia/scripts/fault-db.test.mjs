/**
 * The pure parts of scripts/fault-db.mjs: the command line, the check that
 * only this run's own database is ever signalled, and the sums made from the
 * recorded turns and /ready polls. The faults themselves are not run here
 * (they stop and pause a database, and take minutes); run the script by hand.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_HOLD_SECONDS,
  DEFAULT_OUT_DIR,
  DRAFT_TARGETS,
  FAST_FAIL_MS,
  FAULTS,
  analyseFault,
  childrenOf,
  compareWithTargets,
  describeApiExit,
  failingChecks,
  ownPostmasterPid,
  parseArgs,
  parseProcStat,
  renderMarkdown,
  summariseTurns,
} from "./fault-db.mjs";

test("with no options, both faults run in order, each held for the default time", () => {
  assert.deepEqual(parseArgs([]), {
    faults: FAULTS,
    holdSeconds: DEFAULT_HOLD_SECONDS,
    outDir: DEFAULT_OUT_DIR,
    pgBinDir: null,
    help: false,
  });
  assert.deepEqual(FAULTS, ["stop", "freeze"]);
});

test("options are read; faults always run in the documented order, once each", () => {
  const options = parseArgs(["--faults", "freeze, stop,freeze", "--hold", "7", "--out", "x"]);
  assert.deepEqual(options.faults, ["stop", "freeze"]);
  assert.equal(options.holdSeconds, 7);
  assert.equal(options.outDir, "x");
  assert.deepEqual(parseArgs(["--faults", "freeze"]).faults, ["freeze"]);
  assert.equal(parseArgs(["--help"]).help, true);
});

test("bad options are refused with a plain message, and so is any outside database", () => {
  assert.throws(() => parseArgs(["--faults", "crash"]), /unknown fault "crash"/);
  assert.throws(() => parseArgs(["--hold", "0"]), /--hold must be a whole number of at least 1/);
  assert.throws(() => parseArgs(["--hold", "2.5"]), /--hold must be a whole number/);
  assert.throws(() => parseArgs(["--hold"]), /--hold needs a value/);
  assert.throws(() => parseArgs(["--out", "--help"]), /--out needs a value/);
  assert.throws(() => parseArgs(["--fast"]), /unknown option --fast/);
  assert.throws(
    () => parseArgs(["--database-url", "postgres://x@127.0.0.1:5433/db"]),
    /only ever uses a throwaway one/,
  );
});

test("/proc stat lines are read after the program name, which may hold spaces and brackets", () => {
  assert.deepEqual(parseProcStat("4242 (postgres) S 4200 4242 4242 0 -1"), {
    pid: 4242,
    state: "S",
    ppid: 4200,
  });
  assert.deepEqual(parseProcStat("77 (odd (name) x) T 4242 77 77 0"), {
    pid: 77,
    state: "T",
    ppid: 4242,
  });
  assert.equal(parseProcStat("garbage"), null);
});

test("only the direct children of the postmaster are picked", () => {
  const stats = [
    { pid: 10, ppid: 1 },
    { pid: 11, ppid: 10 },
    { pid: 12, ppid: 10 },
    { pid: 13, ppid: 11 },
    null,
  ];
  assert.deepEqual(childrenOf(10, stats), [11, 12]);
});

test("a postmaster is signalled only if its command line names this run's data folder", () => {
  const dataDir = "/tmp/eunomia-fault-abc/data";
  const own = ["/usr/lib/postgresql/16/bin/postgres", "-D", dataDir, "-p", "41000"].join("\0");
  assert.equal(ownPostmasterPid(`4242\n${dataDir}\n`, own, dataDir), 4242);
  // Another server, such as the shared development database, is refused.
  const other = ["/usr/lib/postgresql/16/bin/postgres", "-D", "/var/lib/postgresql/data"].join(
    "\0",
  );
  assert.throws(() => ownPostmasterPid("4242\n", other, dataDir), /refusing to signal it/);
  // A reused process id that is no longer postgres is refused.
  assert.throws(
    () => ownPostmasterPid("4242\n", ["/bin/sleep", dataDir].join("\0"), dataDir),
    /refusing to signal it/,
  );
  // A folder that only starts with the same text is not the same folder.
  assert.throws(
    () =>
      ownPostmasterPid(
        "4242\n",
        ["/usr/bin/postgres", "-D", `${dataDir}-other`].join("\0"),
        dataDir,
      ),
    /refusing to signal it/,
  );
  assert.throws(() => ownPostmasterPid("\n", own, dataDir), /does not start with a process id/);
  assert.throws(() => ownPostmasterPid("1\n", own, dataDir), /does not start with a process id/);
});

test("failing /ready checks are those not starting with ok", () => {
  assert.deepEqual(
    failingChecks({
      checks: { auditStore: "ok (database)", serverLock: "unavailable: lost", traceStore: 3 },
    }),
    ["serverLock", "traceStore"],
  );
  assert.deepEqual(failingChecks(null), []);
  assert.deepEqual(failingChecks({}), []);
});

const turn = (sentAt, endedAt, status, error = null) => ({ sentAt, endedAt, status, error });

test("turns that fail quickly are 'fail fast', with their codes and error rate", () => {
  const summary = summariseTurns([turn(0, 5, 500), turn(10, 30, 500), turn(20, 25, 200)]);
  assert.equal(summary.turns, 3);
  assert.equal(summary.failed, 2);
  assert.equal(summary.errorRate, 0.6667);
  assert.deepEqual(summary.statusCounts, { 200: 1, 500: 2 });
  assert.equal(summary.behaviour, "fail fast");
  assert.deepEqual(summary.failedDurationMs, { p50: 5, p95: 20, max: 20 });
});

test("a failure slower than the fast-fail limit is 'fail slowly'; no reply in time is 'hang'", () => {
  assert.equal(summariseTurns([turn(0, FAST_FAIL_MS + 1, 500)]).behaviour, "fail slowly");
  const hung = summariseTurns([turn(0, 25_000, null, "timeout"), turn(0, 3, null, "connection")]);
  assert.equal(hung.behaviour, "hang");
  assert.equal(hung.hung, 1);
  assert.deepEqual(hung.statusCounts, { "no reply (timeout)": 1, "no reply (connection)": 1 });
  assert.equal(hung.errorRate, 1);
});

test("'fail fast' is judged on the slowest failure, not the fastest", () => {
  const mixed = summariseTurns([turn(0, 5, 500), turn(0, FAST_FAIL_MS + 500, 500)]);
  assert.equal(mixed.behaviour, "fail slowly");
  assert.deepEqual(mixed.failedDurationMs, {
    p50: 5,
    p95: FAST_FAIL_MS + 500,
    max: FAST_FAIL_MS + 500,
  });
});

test("turns all served, but held longer than the limit, are 'served slowly'", () => {
  assert.equal(summariseTurns([turn(0, 5_000, 200)]).behaviour, "served slowly");
  assert.equal(summariseTurns([turn(0, 5, 200)]).behaviour, "no failures");
  const none = summariseTurns([]);
  assert.equal(none.errorRate, null);
  assert.equal(none.behaviour, "no failures");
});

test("a fault's detection, recovery and first good turn are timed from the right moments", () => {
  const readyChecks = [
    { sentAt: 900, endedAt: 905, status: 200, failing: [] },
    { sentAt: 1_000, endedAt: 1_450, status: 503, failing: ["serverLock"] },
    { sentAt: 3_000, endedAt: 5_000, status: null, failing: [] },
    { sentAt: 11_000, endedAt: 11_010, status: 503, failing: ["serverLock"] },
    { sentAt: 14_000, endedAt: 14_005, status: 200, failing: [] },
  ];
  const turns = [
    turn(500, 510, 200), // before the fault
    turn(1_100, 1_120, 500), // during
    turn(2_000, 10_300, 200), // during, held, answered after the restore
    turn(10_500, 10_520, 500), // while recovering
    turn(14_100, 14_110, 200),
  ];
  const result = analyseFault({
    fault: "freeze",
    faultAt: 1_000,
    restoredAt: 10_000,
    readyChecks,
    turns,
  });
  assert.equal(result.heldSeconds, 9);
  assert.equal(result.detection.seconds, 0.45);
  assert.deepEqual(result.detection.failingChecks, ["serverLock"]);
  assert.equal(result.detection.firstNoAnswerSeconds, 4);
  assert.equal(result.detection.readyPollsWithNoAnswer, 1);
  assert.equal(result.duringFault.turns, 2);
  assert.equal(result.duringFault.failed, 1);
  assert.equal(result.whileRecovering.turns, 1);
  assert.equal(result.recovery.seconds, 4.01);
  assert.deepEqual(result.firstSuccessfulTurn, {
    secondsAfterRestore: 0.3,
    tookMs: 8300,
    sentBeforeRestore: true,
  });
});

test("only a 503 counts as detection: no answer, or another code, does not", () => {
  const result = analyseFault({
    fault: "freeze",
    faultAt: 1_000,
    restoredAt: 30_000,
    readyChecks: [
      { sentAt: 1_000, endedAt: 3_000, status: null, failing: [] },
      { sentAt: 3_100, endedAt: 3_200, status: 500, failing: [] },
      { sentAt: 3_300, endedAt: 7_000, status: 503, failing: ["serverLock"] },
    ],
    turns: [],
  });
  assert.equal(result.detection.seconds, 6);
  assert.equal(result.detection.firstNoAnswerSeconds, 2);
});

test("a fault that /ready never noticed, or never recovered from, reports nothing rather than a guess", () => {
  const result = analyseFault({
    fault: "stop",
    faultAt: 1_000,
    restoredAt: 2_000,
    readyChecks: [{ sentAt: 2_500, endedAt: 2_600, status: 503, failing: [] }],
    turns: [],
  });
  // A 503 that came only after the database was back is not detection.
  assert.equal(result.detection.seconds, null);
  assert.equal(result.recovery.seconds, null);
  assert.equal(result.firstSuccessfulTurn, null);
  assert.deepEqual(compareWithTargets(result), { detection: "not seen", recovery: "not seen" });
});

test("times are compared with doc 20's draft targets: 10 s to notice, 50 s to recover", () => {
  assert.deepEqual(DRAFT_TARGETS, { detectionSeconds: 10, recoverySeconds: 50 });
  assert.deepEqual(
    compareWithTargets({ detection: { seconds: 10 }, recovery: { seconds: 50.01 } }),
    { detection: "within", recovery: "over" },
  );
});

test("the markdown table has one row per fault and states its conditions", () => {
  const result = analyseFault({
    fault: "stop",
    faultAt: 0,
    restoredAt: 20_000,
    readyChecks: [
      { sentAt: 0, endedAt: 50, status: 503, failing: ["serverLock"] },
      { sentAt: 23_000, endedAt: 23_900, status: 200, failing: [] },
    ],
    turns: [turn(100, 130, 500), turn(24_000, 24_010, 200)],
  });
  const markdown = renderMarkdown({
    conditions: {
      commit: "abc123",
      workingTreeClean: true,
      cpuCount: 2,
      cpuModel: "Test CPU",
      totalMemoryGb: 8,
      platform: "Linux",
      nodeVersion: "22.0.0",
      postgres: "throwaway PostgreSQL 16",
      holdSeconds: 20,
      baselineSeconds: 5,
      turnIntervalMs: 250,
      readyIntervalMs: 100,
      readyProbeTimeoutMs: 2000,
      turnTimeoutMs: 25000,
    },
    faults: [{ ...result, targets: compareWithTargets(result) }],
  });
  assert.match(
    markdown,
    /\| stop \| 0\.05 s \| 1 \| 100% \| 500 ×1 \| 30 ms \/ 30 ms \| fail fast \| 3\.9 s \| 4\.01 s \| within \| within \| kept running \|/,
  );
  assert.match(markdown, /commit abc123, 2 CPUs/);
  assert.match(markdown, /Node\.js 22\.0\.0/);
  assert.match(markdown, /each fault held 20 s/);
  assert.match(markdown, /DRAFT, not approved/);
  assert.doesNotMatch(markdown, /uncommitted/);
});

test("an API that exits by itself is timed from its fault, and named under the table", () => {
  assert.equal(describeApiExit({ at: null, code: null, signal: null }, 5_000), null);
  assert.deepEqual(describeApiExit({ at: 5_250, code: 1, signal: null }, 5_000), {
    secondsAfterFaultBegan: 0.25,
    code: 1,
    signal: null,
  });
  const result = analyseFault({
    fault: "stop",
    faultAt: 0,
    restoredAt: 1_000,
    readyChecks: [],
    turns: [],
  });
  const markdown = renderMarkdown({
    conditions: { commit: "abc", workingTreeClean: true },
    faults: [
      {
        ...result,
        targets: compareWithTargets(result),
        apiExited: { secondsAfterFaultBegan: 0.25, code: 1, signal: null },
      },
    ],
  });
  assert.match(
    markdown,
    /"stop": the API process exited by itself\*\* 0\.25 s after the fault began/,
  );
  assert.match(markdown, /exit code 1/);
  assert.match(markdown, /not measured/);
  assert.match(markdown, /\| exited \(crashed\) \|/);
});
