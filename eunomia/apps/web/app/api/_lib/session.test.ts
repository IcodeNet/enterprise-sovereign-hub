import assert from "node:assert/strict";
import test from "node:test";
import {
  COOKIE_CHUNK_BYTES,
  SESSION_COOKIE,
  clearSessionCookieHeaders,
  parseCookies,
  readSession,
  seal,
  sessionCookieHeaders,
  unseal,
  type Session,
} from "./session";
import { cookieHeaderFrom } from "./test-provider";

const SECRET = "0123456789abcdef0123456789abcdef-secret";
const OTHER_SECRET = "ffffffffffffffffffffffffffffffff-other";
const FAR_FUTURE = Math.floor(Date.now() / 1000) + 3600;

const session = (accessToken = "access-token-abc"): Session => ({
  accessToken,
  refreshToken: "refresh-token-xyz",
  expiresAt: FAR_FUTURE,
  subject: "person-123",
  signedInAt: FAR_FUTURE - 3600,
});

const requestWith = (cookie: string, url = "https://web.example/api/x") =>
  new Request(url, { headers: cookie ? { cookie } : {} });

test("seal then unseal gives back the same contents, and the value hides them", () => {
  const sealed = seal(session(), SECRET, "purpose");
  assert.ok(sealed.startsWith("v1."));
  assert.ok(!sealed.includes("access-token-abc"));
  assert.deepEqual(unseal(sealed, SECRET, "purpose"), session());
});

test("each seal uses a fresh random start, so the same contents look different", () => {
  assert.notEqual(seal(session(), SECRET, "p"), seal(session(), SECRET, "p"));
});

test("a changed value is rejected", () => {
  const sealed = seal(session(), SECRET, "p");
  const flipped = sealed.slice(0, -2) + (sealed.endsWith("AA") ? "BB" : "AA");
  assert.equal(unseal(flipped, SECRET, "p"), null);
  assert.equal(unseal(`v2.${sealed.slice(3)}`, SECRET, "p"), null, "unknown version");
  assert.equal(unseal("v1.", SECRET, "p"), null);
  assert.equal(unseal("garbage", SECRET, "p"), null);
});

test("the wrong secret or the wrong purpose is rejected", () => {
  const sealed = seal(session(), SECRET, "p");
  assert.equal(unseal(sealed, OTHER_SECRET, "p"), null);
  assert.equal(unseal(sealed, SECRET, "another purpose"), null);
});

test("a small session fits one cookie with the HttpOnly, SameSite=Lax and Secure flags", () => {
  const headers = sessionCookieHeaders(requestWith(""), session(), SECRET);
  assert.equal(headers.length, 1);
  assert.match(headers[0], new RegExp(`^${SESSION_COOKIE}=v1\\.`));
  for (const flag of ["Path=/", "HttpOnly", "SameSite=Lax", "Secure"]) {
    assert.ok(headers[0].split("; ").includes(flag), flag);
  }
  const read = readSession(requestWith(cookieHeaderFrom(headers)), SECRET);
  assert.equal(read?.subject, "person-123");
  assert.equal(read?.accessToken, "access-token-abc");
});

test("Secure is left off only for plain http on this computer", () => {
  const local = sessionCookieHeaders(requestWith("", "http://localhost:3000/x"), session(), SECRET);
  assert.ok(!local[0].includes("Secure"));
  const remote = sessionCookieHeaders(requestWith("", "http://web.example/x"), session(), SECRET);
  assert.ok(remote[0].includes("Secure"));
});

test("behind an https proxy that passes localhost on, the configured https address keeps Secure", () => {
  process.env.EUNOMIA_WEB_OIDC_REDIRECT_URI = "https://eunomia.example/api/auth/callback";
  try {
    const proxied = sessionCookieHeaders(
      requestWith("", "http://localhost:3000/x"),
      session(),
      SECRET,
    );
    assert.ok(proxied[0].includes("Secure"));
  } finally {
    delete process.env.EUNOMIA_WEB_OIDC_REDIRECT_URI;
  }
});

test("a session over the size limit is split into numbered cookies and put back together", () => {
  const big = session("t".repeat(COOKIE_CHUNK_BYTES * 2));
  const headers = sessionCookieHeaders(requestWith(""), big, SECRET);
  assert.ok(headers.length >= 3);
  headers.forEach((header, index) => {
    assert.ok(header.startsWith(`${SESSION_COOKIE}.${index}=`));
    assert.ok(header.split("; ")[0].length <= COOKIE_CHUNK_BYTES + 32);
  });
  assert.equal(
    readSession(requestWith(cookieHeaderFrom(headers)), SECRET)?.accessToken,
    big.accessToken,
  );
});

test("writing a smaller session clears the leftover pieces of a larger one", () => {
  const first = sessionCookieHeaders(
    requestWith(""),
    session("t".repeat(COOKIE_CHUNK_BYTES * 2)),
    SECRET,
  );
  const jar = cookieHeaderFrom(first);
  const second = sessionCookieHeaders(requestWith(jar), session(), SECRET);
  const cleared = second.filter((header) => header.includes("Max-Age=0"));
  assert.equal(cleared.length, first.length);
  assert.equal(
    readSession(requestWith(cookieHeaderFrom([...first, ...second])), SECRET)?.accessToken,
    "access-token-abc",
  );
});

test("clearing removes the single cookie and every numbered piece", () => {
  const jar = cookieHeaderFrom(
    sessionCookieHeaders(requestWith(""), session("t".repeat(COOKIE_CHUNK_BYTES * 2)), SECRET),
  );
  const cleared = clearSessionCookieHeaders(requestWith(jar));
  assert.ok(cleared.every((header) => header.includes("Max-Age=0")));
  assert.equal(cookieHeaderFrom(cleared), "");
  assert.ok(cleared.length > 2);
});

test("a tampered, foreign-key or expired session reads as signed out", () => {
  const jar = cookieHeaderFrom(sessionCookieHeaders(requestWith(""), session(), SECRET));
  assert.equal(readSession(requestWith(jar), OTHER_SECRET), null);
  assert.equal(readSession(requestWith(jar.slice(0, -3) + "AAA"), SECRET), null);
  assert.equal(readSession(requestWith(jar), SECRET, FAR_FUTURE + 1), null, "expired");
  assert.equal(readSession(requestWith(""), SECRET), null);
});

test("cookie header parsing keeps the first of a repeated name", () => {
  assert.equal(parseCookies("a=1; b=2; a=3").get("a"), "1");
  assert.equal(parseCookies(null).size, 0);
});

test("only the first 8 cookie pieces are read, and a session too big for 8 is not written", () => {
  const big = session("x".repeat(COOKIE_CHUNK_BYTES * 8));
  assert.throws(() => sessionCookieHeaders(new Request("https://web.example/"), big, SECRET));
  // Eight pieces made by hand, then a ninth that must be ignored (it would break the seal).
  const sealed = seal(session(), SECRET, SESSION_COOKIE);
  const cut = Math.ceil(sealed.length / 8);
  const pieces = Array.from({ length: 8 }, (_, i) => sealed.slice(i * cut, (i + 1) * cut));
  const cookies = pieces.map((piece, i) => `${SESSION_COOKIE}.${i}=${piece}`);
  assert.ok(
    readSession(requestWith([...cookies, `${SESSION_COOKIE}.8=ignored`].join("; ")), SECRET),
  );
  assert.equal(readSession(requestWith(cookies.slice(0, 7).join("; ")), SECRET), null);
});
