/**
 * The state behind the Settings and "Partners and keys" panels
 * (model/token-scoped-read.ts, used by hooks/useTokenScopedRead.ts): data is
 * shown only for the token that read it, is cleared with the token, and a
 * closed panel never keeps saying "reading…" (CodeRabbit on PR #203). Each
 * test walks the same steps the hook takes, in the same order.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_READ,
  failRead,
  finishRead,
  type ReadState,
  startRead,
  stopRead,
  visibleRead,
} from "./token-scoped-read";

type View = { who: string };
const NOTHING = { view: null, error: null, loading: false };

function loadedFor(token: string, who: string): ReadState<View> {
  return finishRead<View>(token, { who });
}

test("data read with one token is shown for that token only", () => {
  const state = loadedFor("reviewer-a", "a's partners");
  assert.deepEqual(visibleRead(state, "reviewer-a", true), {
    view: { who: "a's partners" },
    error: null,
    loading: false,
  });
  // The token was changed in the page: before any effect has run, nothing of A's shows.
  assert.deepEqual(visibleRead(state, "reviewer-b", true), NOTHING);
  // Nor while the panel is closed and opened again with the other token.
  assert.deepEqual(visibleRead(state, "reviewer-b", false), NOTHING);
});

test("a read error is also kept with its token, so another token does not see it", () => {
  const state = failRead<View>("customer-x", "The partner and key list is for reviewers.");
  assert.equal(
    visibleRead(state, "customer-x", true).error,
    "The partner and key list is for reviewers.",
  );
  assert.deepEqual(visibleRead(state, "reviewer-b", true), NOTHING);
});

test("a read with a new token drops the old token's data at once", () => {
  const next = startRead(loadedFor("reviewer-a", "a's partners"), "reviewer-b");
  assert.deepEqual(next, { forToken: "reviewer-b", view: null, error: null, loading: true });
  assert.deepEqual(visibleRead(next, "reviewer-b", true), { ...NOTHING, loading: true });
});

test("opening the panel again with the same token keeps its data while it reads again", () => {
  const next = startRead(loadedFor("reviewer-a", "a's partners"), "reviewer-a");
  assert.deepEqual(visibleRead(next, "reviewer-a", true), {
    view: { who: "a's partners" },
    error: null,
    loading: true,
  });
});

test("clearing the token clears everything", () => {
  const stopped = stopRead(loadedFor("reviewer-a", "a's partners"), "");
  assert.equal(stopped, EMPTY_READ);
  assert.deepEqual(visibleRead(stopped, "", true), NOTHING);
  // Even before the effect runs, an empty token shows nothing.
  assert.deepEqual(visibleRead(loadedFor("reviewer-a", "x"), "", true), NOTHING);
});

test("closing the panel while it reads stops the 'reading…' line", () => {
  const reading = startRead<View>(EMPTY_READ, "reviewer-a");
  // While the panel is closed nothing says loading, even before the effect runs.
  assert.equal(visibleRead(reading, "reviewer-a", false).loading, false);
  // The effect then turns loading off for good: the cancelled read never answers.
  const stopped = stopRead(reading, "reviewer-a");
  assert.equal(stopped.loading, false);
  assert.equal(visibleRead(stopped, "reviewer-a", true).loading, false);
});

test("stopping when nothing changes gives back the same state, so React does not render again", () => {
  const loaded = loadedFor("reviewer-a", "a's partners");
  assert.equal(stopRead(loaded, "reviewer-a"), loaded);
  assert.equal(stopRead(EMPTY_READ, ""), EMPTY_READ);
});
