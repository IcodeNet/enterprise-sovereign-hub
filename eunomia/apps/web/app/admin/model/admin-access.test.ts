import assert from "node:assert/strict";
import test from "node:test";
import {
  adminAccess,
  readSession,
  SESSION_FAILED,
  SESSION_TOKEN,
  staffOnlyMessage,
  tokenToCheck,
  viewerOf,
  type AdminAccess,
} from "./admin-access";

const SIGN_IN_OFF = { signInEnabled: false, signedIn: false };
const SIGNED_OUT = { signInEnabled: true, signedIn: false };
const SIGNED_IN = { signInEnabled: true, signedIn: true, subject: "person-1" };

test("nothing is decided while the session loads", () => {
  assert.deepEqual(adminAccess(null, "demo-reviewer-001", null), { kind: "checking" });
});

test("sign-in on and nobody signed in: signed out, whatever token was typed", () => {
  assert.deepEqual(adminAccess(SIGNED_OUT, "demo-reviewer-001", null), { kind: "signed-out" });
  assert.equal(tokenToCheck(SIGNED_OUT, "demo-reviewer-001"), null);
});

test("sign-in on and signed in: the session is checked, never a typed token", () => {
  assert.equal(tokenToCheck(SIGNED_IN, "demo-reviewer-001"), SESSION_TOKEN);
  assert.deepEqual(adminAccess(SIGNED_IN, "", { viewer: "signed-in:person-1", status: 200 }), {
    kind: "staff",
  });
  assert.deepEqual(adminAccess(SIGNED_IN, "", { viewer: "signed-in:person-1", status: 403 }), {
    kind: "not-staff",
    canChangeToken: false,
  });
  // The session ended between loading the page and the check.
  assert.deepEqual(adminAccess(SIGNED_IN, "", { viewer: "signed-in:person-1", status: 401 }), {
    kind: "signed-out",
  });
});

test("sign-in off: a token must be typed; a refused one says so", () => {
  assert.deepEqual(adminAccess(SIGN_IN_OFF, "   ", null), { kind: "needs-token", rejected: false });
  assert.equal(tokenToCheck(SIGN_IN_OFF, "  demo-reviewer-001 "), "demo-reviewer-001");
  assert.deepEqual(adminAccess(SIGN_IN_OFF, "wrong", { viewer: "token:wrong", status: 401 }), {
    kind: "needs-token",
    rejected: true,
  });
  assert.deepEqual(
    adminAccess(SIGN_IN_OFF, "demo-customer-001", {
      viewer: "token:demo-customer-001",
      status: 403,
    }),
    { kind: "not-staff", canChangeToken: true },
  );
  assert.deepEqual(
    adminAccess(SIGN_IN_OFF, "demo-reviewer-001", {
      viewer: "token:demo-reviewer-001",
      status: 200,
    }),
    { kind: "staff" },
  );
});

test("a check made with another token never grants this one", () => {
  // A reviewer's check, then a customer's token typed: wait for the customer's own check.
  assert.deepEqual(
    adminAccess(SIGN_IN_OFF, "demo-customer-001", {
      viewer: "token:demo-reviewer-001",
      status: 200,
    }),
    { kind: "checking" },
  );
});

test("the staff check belongs to a viewer: another person signed in is never staff until their own check", () => {
  const OTHER = { signInEnabled: true, signedIn: true, subject: "person-2" };
  const firstPersonStaff = { viewer: "signed-in:person-1", status: 200 } as const;
  // Both people are checked with the same fixed SESSION_TOKEN: the token alone cannot tell them apart.
  assert.equal(tokenToCheck(OTHER, ""), tokenToCheck(SIGNED_IN, ""));
  assert.deepEqual(adminAccess(SIGNED_IN, "", firstPersonStaff), { kind: "staff" });
  // Person 2 signs in on the same browser: person 1's "staff" answer does not carry over.
  assert.deepEqual(adminAccess(OTHER, "", firstPersonStaff), { kind: "checking" });
  // Only person 2's own check decides: a customer is not staff, a reviewer is.
  assert.deepEqual(adminAccess(OTHER, "", { viewer: "signed-in:person-2", status: 403 }), {
    kind: "not-staff",
    canChangeToken: false,
  });
  assert.deepEqual(adminAccess(OTHER, "", { viewer: "signed-in:person-2", status: 200 }), {
    kind: "staff",
  });
  // A session without a subject never matches a named person's check.
  assert.deepEqual(adminAccess({ signInEnabled: true, signedIn: true }, "", firstPersonStaff), {
    kind: "checking",
  });
});

test("no answer, an older API and a server error are not staff, and say why", () => {
  const failed = adminAccess(SIGN_IN_OFF, "t", { viewer: "token:t", failed: true });
  assert.equal(failed.kind, "unavailable");
  const older = adminAccess(SIGN_IN_OFF, "t", { viewer: "token:t", status: 404 });
  assert.equal(older.kind, "unavailable");
  assert.match(staffOnlyMessage(older) ?? "", /older than the staff page/);
  const broken = adminAccess(SIGN_IN_OFF, "t", { viewer: "token:t", status: 502 });
  assert.match(staffOnlyMessage(broken) ?? "", /HTTP 502/);
});

test("only staff are shown no 'staff only' message; every other state has one", () => {
  const states: AdminAccess[] = [
    { kind: "checking" },
    { kind: "needs-token", rejected: false },
    { kind: "needs-token", rejected: true },
    { kind: "signed-out" },
    { kind: "not-staff", canChangeToken: false },
    { kind: "not-staff", canChangeToken: true },
    { kind: "unavailable", message: "x" },
    { kind: "session-failed" },
  ];
  for (const state of states) assert.ok(staffOnlyMessage(state), state.kind);
  assert.equal(staffOnlyMessage({ kind: "staff" }), null);
});

test("a customer token refused with sign-in off says how to give another; with sign-in on it does not", () => {
  assert.match(
    staffOnlyMessage({ kind: "not-staff", canChangeToken: true }) ?? "",
    /choose Change token/,
  );
  assert.doesNotMatch(
    staffOnlyMessage({ kind: "not-staff", canChangeToken: false }) ?? "",
    /Change token/,
  );
});

test("a failed session request is not 'sign-in off': no token form, and the page says to try again", () => {
  assert.deepEqual(adminAccess(SESSION_FAILED, "demo-reviewer-001", null), {
    kind: "session-failed",
  });
  assert.match(staffOnlyMessage({ kind: "session-failed" }) ?? "", /Try again/);
});

/** A fake `fetch` that answers with `answer` (or throws it). */
const answering = (answer: Response | Error) =>
  (async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  }) as unknown as typeof globalThis.fetch;

test("readSession: an answer is read; no answer or a failed answer is SESSION_FAILED, never sign-in off", async () => {
  const ok = new Response(JSON.stringify({ signInEnabled: true, signedIn: true, subject: "p-1" }));
  assert.deepEqual(await readSession(answering(ok)), {
    signInEnabled: true,
    signedIn: true,
    subject: "p-1",
  });
  assert.equal(await readSession(answering(new TypeError("Failed to fetch"))), SESSION_FAILED);
  assert.equal(await readSession(answering(new Response("{}", { status: 502 }))), SESSION_FAILED);
  assert.equal(await readSession(answering(new Response("not json"))), SESSION_FAILED);
});

test("the viewer names the signed-in person, not the fixed session word, so two reviewers differ", () => {
  const a = viewerOf(SIGNED_IN, "");
  const b = viewerOf({ ...SIGNED_IN, subject: "person-2" }, "");
  assert.ok(a && b && a !== b);
  assert.equal(viewerOf(SIGNED_OUT, "demo-reviewer-001"), null);
  assert.equal(viewerOf(SIGN_IN_OFF, "  demo-reviewer-001 "), "token:demo-reviewer-001");
  assert.equal(viewerOf(SIGN_IN_OFF, " "), null);
});
