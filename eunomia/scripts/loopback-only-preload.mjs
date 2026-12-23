/**
 * Loaded with `node --import` into the API that the offline checks start
 * (scripts/offline-harness.mjs: the load test, the database fault test, the
 * clean-install check and the upgrade check), so that API listens on this
 * machine's loopback address, 127.0.0.1, only. The API itself listens on every
 * address (0.0.0.0, apps/api/src/server.ts), which a server needs; a throwaway
 * API for a check does not, and other machines should not reach it while it
 * runs. An older release's API (the upgrade check's) has no setting for this,
 * so the address is changed here, before any code of the API runs.
 *
 * Only a listen on "every address" is changed: 0.0.0.0, "::" or no address at
 * all. A listen on a named address, or on a socket file, is left as it is.
 */
import net from "node:net";

/** Addresses that mean "every address on this machine". */
const EVERY_ADDRESS = new Set(["0.0.0.0", "::", "::0", "0:0:0:0:0:0:0:0"]);
export const LOOPBACK = "127.0.0.1";

/**
 * The arguments for `server.listen`, with an "every address" host replaced by
 * LOOPBACK. Covers the two forms Node accepts for a port: an options object
 * (`{ port, host }`, which Fastify uses) and `(port[, host][, backlog][, callback])`.
 */
export function loopbackListenArgs(args) {
  const [first, ...rest] = args;
  // listen() or listen(callback): any free port, on every address.
  if (first === undefined || typeof first === "function") return [0, LOOPBACK, ...args];
  if (first !== null && typeof first === "object") {
    if (first.path !== undefined || first.fd !== undefined || first._handle) return args;
    if (first.host === undefined || EVERY_ADDRESS.has(first.host)) {
      return [{ ...first, host: LOOPBACK }, ...rest];
    }
    return args;
  }
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    const [second, ...others] = rest;
    if (typeof second === "string") {
      return EVERY_ADDRESS.has(second) ? [first, LOOPBACK, ...others] : args;
    }
    return [first, LOOPBACK, ...rest];
  }
  return args;
}

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function listenOnLoopback(...args) {
  return listen.apply(this, loopbackListenArgs(args));
};
