import assert from "node:assert/strict";
import test from "node:test";
import {
  adminAccess,
  SESSION_TOKEN,
  staffOnlyMessage,
  tokenToCheck,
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
  assert.deepEqual(adminAccess(SIGNED_IN, "", { token: SESSION_TOKEN, status: 200 }), {
    kind: "staff",
  });
  assert.deepEqual(adminAccess(SIGNED_IN, "", { token: SESSION_TOKEN, status: 403 }), {
    kind: "not-staff",
  });
  // The session ended between loading the page and the check.
  assert.deepEqual(adminAccess(SIGNED_IN, "", { token: SESSION_TOKEN, status: 401 }), {
    kind: "signed-out",
  });
});

test("sign-in off: a token must be typed; a refused one says so", () => {
  assert.deepEqual(adminAccess(SIGN_IN_OFF, "   ", null), { kind: "needs-token", rejected: false });
  assert.equal(tokenToCheck(SIGN_IN_OFF, "  demo-reviewer-001 "), "demo-reviewer-001");
  assert.deepEqual(adminAccess(SIGN_IN_OFF, "wrong", { token: "wrong", status: 401 }), {
    kind: "needs-token",
    rejected: true,
  });
  assert.deepEqual(
    adminAccess(SIGN_IN_OFF, "demo-customer-001", { token: "demo-customer-001", status: 403 }),
    { kind: "not-staff" },
  );
  assert.deepEqual(
    adminAccess(SIGN_IN_OFF, "demo-reviewer-001", { token: "demo-reviewer-001", status: 200 }),
    { kind: "staff" },
  );
});

test("a check made with another token never grants this one", () => {
  // A reviewer's check, then a customer's token typed: wait for the customer's own check.
  assert.deepEqual(
    adminAccess(SIGN_IN_OFF, "demo-customer-001", { token: "demo-reviewer-001", status: 200 }),
    { kind: "checking" },
  );
});

test("no answer, an older API and a server error are not staff, and say why", () => {
  const failed = adminAccess(SIGN_IN_OFF, "t", { token: "t", failed: true });
  assert.equal(failed.kind, "unavailable");
  const older = adminAccess(SIGN_IN_OFF, "t", { token: "t", status: 404 });
  assert.equal(older.kind, "unavailable");
  assert.match(staffOnlyMessage(older) ?? "", /older than the staff page/);
  const broken = adminAccess(SIGN_IN_OFF, "t", { token: "t", status: 502 });
  assert.match(staffOnlyMessage(broken) ?? "", /HTTP 502/);
});

test("only staff are shown no 'staff only' message; every other state has one", () => {
  const states: AdminAccess[] = [
    { kind: "checking" },
    { kind: "needs-token", rejected: false },
    { kind: "needs-token", rejected: true },
    { kind: "signed-out" },
    { kind: "not-staff" },
    { kind: "unavailable", message: "x" },
  ];
  for (const state of states) assert.ok(staffOnlyMessage(state), state.kind);
  assert.equal(staffOnlyMessage({ kind: "staff" }), null);
});
