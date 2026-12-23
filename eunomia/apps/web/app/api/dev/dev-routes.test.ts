import assert from "node:assert/strict";
import test from "node:test";
import { GET as questionsGet } from "./questions/route";
import { GET as customerRecordGet } from "./customer-record/route";
import { GET as installationGet } from "./installation/route";
import { GET as policyGet } from "./policy/route";
import { GET as settingsGet } from "./settings/route";
import { GET as partnersGet } from "./partners/route";
import { GET as reviewQueueGet } from "./review-queue/route";
import { GET as readinessGet } from "./readiness/route";
import { GET as scoredSetsGet } from "./scored-sets/route";
import { GET as errorAnalysisGet } from "./error-analysis/route";
import { POST as failureKindsPost } from "./failure-kinds/route";
import { POST as failureKindAssignPost } from "./failure-kinds/assign/route";
import { POST as labelsPost } from "./labels/route";
import { GET as rowsGet, POST as rowsPost } from "./rows/route";
import { POST as rowsActivatePost } from "./rows/activate/route";
import { GET as experimentsGet, POST as experimentsPost } from "./experiments/route";
import { GET as experimentGet } from "./experiments/[id]/route";
import { POST as runsPost } from "./experiments/[id]/runs/route";
import { POST as runTurnsPost } from "./experiments/[id]/runs/[runId]/turns/route";
import { POST as runSetsPost } from "./experiments/[id]/runs/[runId]/sets/route";
import { GET as runProgressGet } from "./experiments/[id]/runs/[runId]/progress/route";
import { POST as feedbackPost } from "../feedback/route";

/** Plan 0003, step 1c: the developer tools go through the web server's own routes, one fixed upstream path each. */

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_SET_TIMEOUT = globalThis.setTimeout;

type Seen = { url: string; method: string; headers: Record<string, string>; body?: unknown };

function stubFetch(): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: init?.body,
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return seen;
}

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  globalThis.setTimeout = ORIGINAL_SET_TIMEOUT;
});

const call = (path: string, method = "GET", body?: string) =>
  new Request(`http://localhost:3000/api/dev/${path}`, {
    method,
    headers: { authorization: "Bearer demo-customer-001", "content-type": "application/json" },
    ...(body ? { body } : {}),
  });
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

test("each developer route goes to its one fixed upstream path, with the method it is used with", async () => {
  const cases: Array<[string, () => Promise<Response>, string, string]> = [
    ["questions", () => questionsGet(call("questions")), "GET", "/v1/dev/questions"],
    [
      "customer-record",
      () => customerRecordGet(call("customer-record")),
      "GET",
      "/v1/dev/customer-record",
    ],
    ["installation", () => installationGet(call("installation")), "GET", "/v1/dev/installation"],
    ["policy", () => policyGet(call("policy")), "GET", "/v1/dev/policy"],
    ["settings", () => settingsGet(call("settings")), "GET", "/v1/dev/settings"],
    ["partners", () => partnersGet(call("partners")), "GET", "/v1/dev/partners"],
    ["review-queue", () => reviewQueueGet(call("review-queue")), "GET", "/v1/dev/review-queue"],
    ["readiness", () => readinessGet(call("readiness")), "GET", "/v1/dev/readiness"],
    ["scored-sets", () => scoredSetsGet(call("scored-sets")), "GET", "/v1/dev/scored-sets"],
    [
      "error-analysis",
      () => errorAnalysisGet(call("error-analysis")),
      "GET",
      "/v1/dev/error-analysis",
    ],
    [
      "failure-kinds",
      () => failureKindsPost(call("failure-kinds", "POST", "{}")),
      "POST",
      "/v1/dev/failure-kinds",
    ],
    [
      "failure-kinds/assign",
      () => failureKindAssignPost(call("failure-kinds/assign", "POST", "{}")),
      "POST",
      "/v1/dev/failure-kinds/assign",
    ],
    ["labels", () => labelsPost(call("labels", "POST", "{}")), "POST", "/v1/dev/labels"],
    ["rows GET", () => rowsGet(call("rows")), "GET", "/v1/dev/rows"],
    ["rows POST", () => rowsPost(call("rows", "POST", "{}")), "POST", "/v1/dev/rows"],
    [
      "rows/activate",
      () => rowsActivatePost(call("rows/activate", "POST", "{}")),
      "POST",
      "/v1/dev/rows/activate",
    ],
    ["experiments GET", () => experimentsGet(call("experiments")), "GET", "/v1/dev/experiments"],
    [
      "experiments POST",
      () => experimentsPost(call("experiments", "POST", "{}")),
      "POST",
      "/v1/dev/experiments",
    ],
    [
      "experiment",
      () => experimentGet(call("experiments/exp-1"), params({ id: "exp-1" })),
      "GET",
      "/v1/dev/experiments/exp-1",
    ],
    [
      "runs",
      () => runsPost(call("experiments/exp-1/runs", "POST", "{}"), params({ id: "exp-1" })),
      "POST",
      "/v1/dev/experiments/exp-1/runs",
    ],
    [
      "run turns",
      () =>
        runTurnsPost(
          call("experiments/exp-1/runs/run-2/turns", "POST", "{}"),
          params({ id: "exp-1", runId: "run-2" }),
        ),
      "POST",
      "/v1/dev/experiments/exp-1/runs/run-2/turns",
    ],
    [
      "run sets",
      () =>
        runSetsPost(
          call("experiments/exp-1/runs/run-2/sets", "POST", "{}"),
          params({ id: "exp-1", runId: "run-2" }),
        ),
      "POST",
      "/v1/dev/experiments/exp-1/runs/run-2/sets",
    ],
    [
      "run progress",
      () =>
        runProgressGet(
          call("experiments/exp-1/runs/run-2/progress"),
          params({ id: "exp-1", runId: "run-2" }),
        ),
      "GET",
      "/v1/dev/experiments/exp-1/runs/run-2/progress",
    ],
  ];
  assert.equal(cases.length, 23, "every developer route and method is covered");
  for (const [name, run, method, path] of cases) {
    const seen = stubFetch();
    const response = await run();
    assert.equal(response.status, 200, name);
    assert.equal(seen.length, 1, name);
    assert.equal(seen[0].method, method, name);
    assert.equal(new URL(seen[0].url).pathname, path, name);
    assert.equal(seen[0].headers.authorization, "Bearer demo-customer-001", name);
  }
});

const BAD_IDS = ["../goal", "a/b", "a%2Fb", "x?y=1", "", "a".repeat(200)];

test("an experiment or run id that is not a plain id is refused with 400 and never sent on", async () => {
  const seen = stubFetch();
  for (const bad of BAD_IDS) {
    const attempts = [
      experimentGet(call("experiments/x"), params({ id: bad })),
      runsPost(call("experiments/x/runs", "POST", "{}"), params({ id: bad })),
      runTurnsPost(
        call("experiments/x/runs/y/turns", "POST", "{}"),
        params({ id: bad, runId: "run-2" }),
      ),
      runTurnsPost(
        call("experiments/x/runs/y/turns", "POST", "{}"),
        params({ id: "exp-1", runId: bad }),
      ),
      runSetsPost(
        call("experiments/x/runs/y/sets", "POST", "{}"),
        params({ id: bad, runId: "run-2" }),
      ),
      runSetsPost(
        call("experiments/x/runs/y/sets", "POST", "{}"),
        params({ id: "exp-1", runId: bad }),
      ),
      runProgressGet(call("experiments/x/runs/y/progress"), params({ id: bad, runId: "run-2" })),
      runProgressGet(call("experiments/x/runs/y/progress"), params({ id: "exp-1", runId: bad })),
    ];
    for (const attempt of attempts) assert.equal((await attempt).status, 400, JSON.stringify(bad));
  }
  assert.equal(seen.length, 0, "nothing reached the API");
});

test("a route without a method the screen uses does not exist", async () => {
  const modules = await Promise.all([
    import("./questions/route"),
    import("./policy/route"),
    import("./settings/route"),
    import("./partners/route"),
    import("./review-queue/route"),
    import("./experiments/[id]/route"),
    import("./experiments/[id]/runs/[runId]/sets/route"),
    import("./experiments/[id]/runs/[runId]/progress/route"),
    import("./failure-kinds/assign/route"),
  ]);
  for (const mod of modules) {
    for (const method of ["PUT", "DELETE", "PATCH"]) assert.equal(method in mod, false, method);
  }
  const rows = await import("./rows/route");
  assert.deepEqual(Object.keys(rows).sort(), ["GET", "POST"]);
});

/** Records the wait each call gives the API. */
function recordTimeouts(): number[] {
  const waits: number[] = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    waits.push(ms ?? 0);
    return ORIGINAL_SET_TIMEOUT(fn, 0x7fffffff);
  }) as unknown as typeof setTimeout;
  return waits;
}

test("starting a play and reading its progress wait only the usual 10 seconds: the API answers at once", async () => {
  stubFetch();
  const waits = recordTimeouts();
  await runSetsPost(
    call("experiments/e/runs/r/sets", "POST", "{}"),
    params({ id: "e", runId: "r" }),
  );
  await runProgressGet(call("experiments/e/runs/r/progress"), params({ id: "e", runId: "r" }));
  assert.deepEqual(waits, [10_000, 10_000]);
});

test("the API's 202 Accepted and 409 Conflict reach the browser as they are", async () => {
  for (const status of [202, 409]) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: "running" }), {
        status,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const response = await runSetsPost(
      call("experiments/e/runs/r/sets", "POST", "{}"),
      params({ id: "e", runId: "r" }),
    );
    assert.equal(response.status, status);
  }
});

test("a long note or row is passed on, an oversized one gets 413", async () => {
  const seen = stubFetch();
  const note = JSON.stringify({ note: "é".repeat(2000) });
  assert.equal((await labelsPost(call("labels", "POST", note))).status, 200);
  assert.equal((await rowsPost(call("rows", "POST", note))).status, 200);
  assert.equal(seen.length, 2);
  const huge = JSON.stringify({ note: "x".repeat(40 * 1024) });
  assert.equal((await labelsPost(call("labels", "POST", huge))).status, 413);
  // Starting an experiment takes the same larger limit (its "testing" note can
  // be 2,000 characters); a 10 KiB body passes, a 40 KiB one does not.
  const mid = JSON.stringify({ note: "x".repeat(10 * 1024) });
  assert.equal((await experimentsPost(call("experiments", "POST", mid))).status, 200);
  assert.equal((await experimentsPost(call("experiments", "POST", huge))).status, 413);
  // The usual routes keep the smaller 8 KiB limit.
  assert.equal((await feedbackPost(call("feedback", "POST", mid))).status, 413);
});
