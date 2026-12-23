/**
 * scripts/loopback-only-preload.mjs: the throwaway API the offline checks start
 * (scripts/offline-harness.mjs) listens on 127.0.0.1 only, even though the API
 * asks for every address (0.0.0.0).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { LOOPBACK, loopbackListenArgs } from "./loopback-only-preload.mjs";
import { LOOPBACK_PRELOAD } from "./offline-harness.mjs";

const callback = () => {};

test("a listen on every address is moved to 127.0.0.1, in each form Node accepts", () => {
  assert.equal(LOOPBACK, "127.0.0.1");
  // Fastify's form, as apps/api/src/server.ts calls it.
  assert.deepEqual(loopbackListenArgs([{ port: 3001, host: "0.0.0.0" }]), [
    { port: 3001, host: LOOPBACK },
  ]);
  assert.deepEqual(loopbackListenArgs([{ port: 3001, host: "::" }, callback]), [
    { port: 3001, host: LOOPBACK },
    callback,
  ]);
  assert.deepEqual(loopbackListenArgs([{ port: 3001 }]), [{ port: 3001, host: LOOPBACK }]);
  assert.deepEqual(loopbackListenArgs([3001, "0.0.0.0", callback]), [3001, LOOPBACK, callback]);
  assert.deepEqual(loopbackListenArgs([3001, callback]), [3001, LOOPBACK, callback]);
  assert.deepEqual(loopbackListenArgs([3001, 511, callback]), [3001, LOOPBACK, 511, callback]);
  assert.deepEqual(loopbackListenArgs([callback]), [0, LOOPBACK, callback]);
  assert.deepEqual(loopbackListenArgs([]), [0, LOOPBACK]);
});

test("a named address and a socket file are left as they are", () => {
  assert.deepEqual(loopbackListenArgs([{ port: 3001, host: "::1" }]), [
    { port: 3001, host: "::1" },
  ]);
  assert.deepEqual(loopbackListenArgs([3001, "127.0.0.2"]), [3001, "127.0.0.2"]);
  assert.deepEqual(loopbackListenArgs([{ path: "/tmp/api.sock" }]), [{ path: "/tmp/api.sock" }]);
  assert.deepEqual(loopbackListenArgs(["/tmp/api.sock"]), ["/tmp/api.sock"]);
});

test("a process started with the harness's preload listens on 127.0.0.1 when it asks for 0.0.0.0", () => {
  const program = [
    'const http = require("node:http");',
    "const server = http.createServer();",
    'server.listen({ port: 0, host: "0.0.0.0" }, () => {',
    "  process.stdout.write(server.address().address);",
    "  server.close();",
    "});",
  ].join("\n");
  const run = (args) => spawnSync(process.execPath, [...args, "-e", program], { encoding: "utf8" });
  const withPreload = run(["--import", LOOPBACK_PRELOAD]);
  assert.equal(withPreload.status, 0, withPreload.stderr);
  assert.equal(withPreload.stdout, LOOPBACK);
  // Without it, the same program listens on every address: the preload is what changes it.
  const without = run([]);
  assert.equal(without.status, 0, without.stderr);
  assert.equal(without.stdout, "0.0.0.0");
});
