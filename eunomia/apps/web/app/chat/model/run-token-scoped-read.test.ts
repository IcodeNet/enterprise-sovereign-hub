/**
 * The effect body of hooks/useTokenScopedRead.ts (model/run-token-scoped-read.ts),
 * run with a fake `fetch` and a fake state setter that keeps the state as
 * React would. Covers a read that answers, an error answer, and the token
 * changing while a read is still running (issue #205, item 1).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { runTokenScopedRead, tokenScopedReadDependencies } from "./run-token-scoped-read";
import { EMPTY_READ, type ReadState, visibleRead } from "./token-scoped-read";

type View = { who: string };

/** A fake `fetch` whose answers the test hands out, one per call, when it chooses. */
function fakeFetch() {
  const calls: { route: string; authorization: string; answer: (response: Response) => void }[] =
    [];
  const fetch = ((route: string, init?: RequestInit) =>
    new Promise<Response>((answer) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ route, authorization: headers.Authorization, answer });
    })) as typeof globalThis.fetch;
  return { fetch, calls };
}

/** Keeps the state the way React's setter would, starting empty. */
function fakeState() {
  let state: ReadState<View> = EMPTY_READ;
  return {
    get: () => state,
    setState: (update: (current: ReadState<View>) => ReadState<View>) => {
      state = update(state);
    },
  };
}

/** Lets the fake answer's `.then` chain run to the end. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const base = {
  route: "/api/dev/partners",
  errorMessage: (status: number) => `The partner list could not be read (status ${status}).`,
  fallbackError: "The partner list could not be read.",
};

test("a read sends the token, says 'reading…', then shows the answer for that token", async () => {
  const { fetch, calls } = fakeFetch();
  const state = fakeState();
  runTokenScopedRead<View>({ ...base, token: "reviewer-a", enabled: true, fetch, ...state });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].route, "/api/dev/partners");
  assert.equal(calls[0].authorization, "Bearer reviewer-a");
  assert.equal(visibleRead(state.get(), "reviewer-a", true).loading, true);

  calls[0].answer(json({ who: "a's partners" }));
  await settle();
  assert.deepEqual(visibleRead(state.get(), "reviewer-a", true), {
    view: { who: "a's partners" },
    error: null,
    loading: false,
  });
});

test("an error answer shows the caller's sentence with the status, and no data", async () => {
  const { fetch, calls } = fakeFetch();
  const state = fakeState();
  runTokenScopedRead<View>({ ...base, token: "customer-x", enabled: true, fetch, ...state });
  calls[0].answer(json({ error: "forbidden" }, 403));
  await settle();
  assert.deepEqual(visibleRead(state.get(), "customer-x", true), {
    view: null,
    error: "The partner list could not be read (status 403).",
    loading: false,
  });
});

test("a failed request that is not an Error shows the fallback sentence", async () => {
  const state = fakeState();
  const fetch = (() => Promise.reject("offline")) as typeof globalThis.fetch;
  runTokenScopedRead<View>({ ...base, token: "reviewer-a", enabled: true, fetch, ...state });
  await settle();
  assert.equal(visibleRead(state.get(), "reviewer-a", true).error, base.fallbackError);
});

test("when the token changes mid-read, the old read's answer is never shown", async () => {
  const { fetch, calls } = fakeFetch();
  const state = fakeState();
  // React runs the clean-up of the first effect before the effect for the new token.
  const cancelFirst = runTokenScopedRead<View>({
    ...base,
    token: "reviewer-a",
    enabled: true,
    fetch,
    ...state,
  });
  cancelFirst?.();
  runTokenScopedRead<View>({ ...base, token: "reviewer-b", enabled: true, fetch, ...state });
  assert.equal(calls[1].authorization, "Bearer reviewer-b");

  // A's read answers late, after B's has started: it changes nothing.
  calls[0].answer(json({ who: "a's partners" }));
  await settle();
  assert.equal(state.get().forToken, "reviewer-b");
  assert.equal(state.get().view, null);
  assert.equal(visibleRead(state.get(), "reviewer-b", true).loading, true);
  assert.equal(visibleRead(state.get(), "reviewer-a", true).view, null);

  calls[1].answer(json({ who: "b's partners" }));
  await settle();
  assert.deepEqual(visibleRead(state.get(), "reviewer-b", true).view, { who: "b's partners" });
});

test("a cancelled read's error is not shown either", async () => {
  const { fetch, calls } = fakeFetch();
  const state = fakeState();
  const cancel = runTokenScopedRead<View>({
    ...base,
    token: "reviewer-a",
    enabled: true,
    fetch,
    ...state,
  });
  cancel?.();
  calls[0].answer(json({}, 500));
  await settle();
  assert.equal(state.get().error, null);
});

test("a closed panel or an empty token reads nothing and stops 'reading…'", () => {
  const { fetch, calls } = fakeFetch();
  const state = fakeState();
  runTokenScopedRead<View>({ ...base, token: "reviewer-a", enabled: true, fetch, ...state });
  // The panel closes: nothing new is fetched and loading turns off.
  assert.equal(
    runTokenScopedRead<View>({ ...base, token: "reviewer-a", enabled: false, fetch, ...state }),
    undefined,
  );
  assert.equal(state.get().loading, false);
  // The token is cleared: everything is cleared.
  runTokenScopedRead<View>({ ...base, token: "", enabled: true, fetch, ...state });
  assert.equal(state.get(), EMPTY_READ);
  assert.equal(calls.length, 1);
});

/** React reruns an effect when any entry of its dependency list differs (Object.is), and only then. */
const differs = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]));

test("bumping `refresh` changes the effect's dependencies, so the list is read again (PR #213)", () => {
  const input = { ...base, token: "reviewer-a", enabled: true, refresh: 0 };
  const before = tokenScopedReadDependencies(input);
  const same = tokenScopedReadDependencies({ ...input });
  const after = tokenScopedReadDependencies({ ...input, refresh: 1 });
  assert.equal(differs(before, same), false);
  assert.equal(differs(before, after), true);
  assert.equal(
    differs(before, tokenScopedReadDependencies({ ...input, token: "reviewer-b" })),
    true,
  );
});
