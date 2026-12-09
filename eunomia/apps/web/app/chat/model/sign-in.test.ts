import assert from "node:assert/strict";
import test from "node:test";
import { isSessionEndedAnswer, parseSessionInfo, signInHref, signInView } from "./sign-in";

test("the session answer is read, and anything odd means sign-in is off", () => {
  assert.deepEqual(parseSessionInfo({ signInEnabled: false, signedIn: false }), {
    signInEnabled: false,
    signedIn: false,
  });
  assert.deepEqual(
    parseSessionInfo({ signInEnabled: true, signedIn: true, subject: "person-1", expiresAt: 5 }),
    { signInEnabled: true, signedIn: true, subject: "person-1" },
  );
  assert.equal(
    parseSessionInfo({ signInEnabled: true, signedIn: true, subject: "p", name: "Alex" }).name,
    "Alex",
  );
  assert.deepEqual(parseSessionInfo({ signInEnabled: true, signedIn: false }), {
    signInEnabled: true,
    signedIn: false,
  });
  for (const odd of [null, "x", 3, { error: "boom" }, { signedIn: true }]) {
    assert.equal(parseSessionInfo(odd).signInEnabled, false);
    assert.equal(parseSessionInfo(odd).signedIn, false);
  }
});

test("the sign-in link carries the current path, encoded", () => {
  assert.equal(signInHref("/chat"), "/api/auth/sign-in?returnTo=%2Fchat");
  assert.equal(signInHref("/chat?a=1&b=2"), "/api/auth/sign-in?returnTo=%2Fchat%3Fa%3D1%26b%3D2");
});

test("only the web server's 'not signed in' 401 ends the session on screen", () => {
  assert.equal(isSessionEndedAnswer(401, { error: "not signed in" }), true);
  assert.equal(isSessionEndedAnswer(401, { error: "something else" }), false);
  assert.equal(isSessionEndedAnswer(403, { error: "not signed in" }), false);
  assert.equal(isSessionEndedAnswer(401, null), false);
});

test("what the screen shows: off, signed out, signed in, or ended", () => {
  const off = { signInEnabled: false, signedIn: false };
  const out = { signInEnabled: true, signedIn: false };
  const inn = { signInEnabled: true, signedIn: true, subject: "person-1", name: "Alex Morgan" };
  assert.deepEqual(signInView(null, false, "/chat"), { kind: "off" });
  assert.deepEqual(signInView(off, true, "/chat"), { kind: "off" });
  assert.deepEqual(signInView(out, false, "/chat"), {
    kind: "signed-out",
    href: "/api/auth/sign-in?returnTo=%2Fchat",
    prompted: false,
  });
  assert.deepEqual(signInView(inn, false, "/chat"), {
    kind: "signed-in",
    subject: "person-1",
    name: "Alex Morgan",
  });
  // Ended only after a signed-in session; nobody signed in gets the plain prompt.
  assert.equal(signInView(inn, true, "/chat").kind, "ended");
  assert.deepEqual(signInView(out, true, "/chat"), {
    kind: "signed-out",
    href: "/api/auth/sign-in?returnTo=%2Fchat",
    prompted: true,
  });
});
