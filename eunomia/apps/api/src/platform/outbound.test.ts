/**
 * Outbound safety (docs/platform-tools.md): blocked addresses refused before
 * any connection, signatures that cannot be replayed, and every bad answer
 * (redirect, error status, not JSON, too large, too slow) failing closed.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  isBlockedAddress,
  OutboundError,
  signBody,
  signedPost,
  verifySignedBody,
} from "./outbound.js";

const SECRET = "s".repeat(40);

test("private, loopback, link-local and mapped addresses are blocked; public ones are not", () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.5.4",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "not-an-address",
  ]) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test("a signature checks; a changed body, a wrong secret or an old timestamp does not", () => {
  const now = 1_763_200_000_000;
  const body = JSON.stringify({ tool: "getCouncilTaxBalance", customer_id: "customer-001" });
  const header = signBody(SECRET, body, now);
  assert.match(header, /^t=1763200000,v1=[0-9a-f]{64}$/);
  assert.equal(verifySignedBody(header, body, SECRET, { nowMs: now }), true);
  assert.equal(verifySignedBody(header, body.replace("001", "002"), SECRET, { nowMs: now }), false);
  assert.equal(verifySignedBody(header, body, "t".repeat(40), { nowMs: now }), false);
  assert.equal(verifySignedBody(header, body, SECRET, { nowMs: now + 301_000 }), false, "replayed");
  assert.equal(verifySignedBody("t=abc,v1=zz", body, SECRET, { nowMs: now }), false);
});

async function expectRefused(promise: Promise<unknown>, reason: OutboundError["reason"]) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof OutboundError, String(error));
    assert.equal(error.reason, reason);
    return true;
  });
}

test("plain http, an address literal in a blocked range, and a name resolving to one are refused", async () => {
  const body = { tool: "t", customer_id: "c" };
  await expectRefused(
    signedPost({ url: new URL("http://records.example/x"), body, secret: SECRET }),
    "not_allowed",
  );
  await expectRefused(
    signedPost({ url: new URL("https://169.254.169.254/latest/meta-data"), body, secret: SECRET }),
    "blocked_address",
  );
  await expectRefused(
    signedPost({ url: new URL("https://[::ffff:127.0.0.1]/x"), body, secret: SECRET }),
    "blocked_address",
  );
  await expectRefused(
    signedPost({ url: new URL("https://localhost/x"), body, secret: SECRET }),
    "blocked_address",
  );
});

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  run: (port: number) => Promise<void>,
) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => handler(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const URL_ = new URL("https://records.brookfield.example/v1/council-tax/balance");
const LIMITS = { connectMs: 300, totalMs: 600, maxBytes: 1024 };

test("a signed request reaches the platform, which can check it; its JSON comes back", async () => {
  const seen: Array<{ host?: string; ok: boolean; body: string }> = [];
  await withServer(
    (req, res, body) => {
      seen.push({
        ...(req.headers.host ? { host: req.headers.host } : {}),
        ok: verifySignedBody(String(req.headers["eunomia-signature"]), body, SECRET),
        body,
      });
      res.writeHead(200, { "content-type": "application/json" }).end('{"band":"C"}');
    },
    async (port) => {
      const data = await signedPost({
        url: URL_,
        body: { tool: "getCouncilTaxBalance", customer_id: "customer-001" },
        secret: SECRET,
        local: { address: "127.0.0.1", port },
        limits: LIMITS,
      });
      assert.deepEqual(data, { band: "C" });
    },
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.ok, true);
  assert.equal(seen[0]!.host, "records.brookfield.example");
  assert.match(seen[0]!.body, /"customer_id":"customer-001"/);
});

test("a redirect, an error status, a non-JSON answer, an oversized one and a slow one all fail closed", async () => {
  const cases: Array<[OutboundError["reason"], (res: ServerResponse) => void]> = [
    ["redirect", (res) => res.writeHead(302, { location: "http://169.254.169.254/" }).end()],
    ["status", (res) => res.writeHead(500, { "content-type": "application/json" }).end("{}")],
    ["not_json", (res) => res.writeHead(200, { "content-type": "text/html" }).end("<html>")],
    ["not_json", (res) => res.writeHead(200, { "content-type": "application/json" }).end("{")],
    [
      "too_large",
      (res) => res.writeHead(200, { "content-type": "application/json" }).end("x".repeat(5000)),
    ],
    ["timeout", () => undefined],
  ];
  for (const [reason, answer] of cases) {
    await withServer(
      (_req, res) => answer(res),
      (port) =>
        expectRefused(
          signedPost({
            url: URL_,
            body: {},
            secret: SECRET,
            local: { address: "127.0.0.1", port },
            limits: LIMITS,
          }),
          reason,
        ),
    );
  }
});
