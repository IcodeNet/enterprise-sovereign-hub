/**
 * Graceful stop (E10 item 6, docs/industrialisation/18-e10-deployment-inventory.md).
 *
 * A signal is a short message the operating system sends to a running
 * program. A container platform (Docker, Azure Container Apps, Kubernetes)
 * stops a container by sending SIGTERM ("please stop"), waits a while, then
 * sends SIGKILL, which ends the program at once with no chance to tidy up.
 * Ctrl+C in a terminal sends SIGINT. Without a handler, Node ends at once on
 * either, so the server's close steps never run.
 *
 * On the first signal this closes the server once: Fastify stops taking new
 * requests, lets the ones already running finish, then runs its onClose
 * hooks (in server.ts: send the last trace spans, stop the review outbox
 * timer, release the PostgreSQL server lock and stop its heartbeat, end the
 * database pool). Then the process exits with EXIT_CLEAN. If closing fails,
 * or is still running after GRACEFUL_STOP_LIMIT_MS, it exits with
 * EXIT_STOP_FAILED so the platform records a bad stop. A second signal while
 * closing (someone pressing Ctrl+C twice) exits at once with EXIT_STOP_FAILED.
 */

import type { FastifyInstance } from "fastify";
import { TURN_TRACE_WRITTEN_BY_MS } from "../routes/chat-turn.js";

/** The signals that ask the API to stop: a platform's stop, and Ctrl+C. */
export const STOP_SIGNALS = ["SIGTERM", "SIGINT"] as const;
export type StopSignal = (typeof STOP_SIGNALS)[number];

/** Exit code for a stop whose close steps all finished in time. */
export const EXIT_CLEAN = 0;
/** Exit code for a stop that failed, ran out of time or was forced by a second signal. */
export const EXIT_STOP_FAILED = 1;

/**
 * The longest normal request is a chat turn: its 20-second deadline, then
 * at most until 23 seconds after the request arrived for its trace write
 * (TURN_TRACE_WRITTEN_BY_MS, E11 doc 19 section 4, item 15). The policy
 * audit append after it has no limit of its own yet (an owner decision,
 * same item); the close-steps margin below is what covers it.
 * Imported, not copied, so the two cannot drift apart.
 * server.ts already imports routes/chat-turn.ts, so this adds no module to
 * the server and no core-to-domain import (the layer boundary check).
 */
export const LONGEST_REQUEST_MS = TURN_TRACE_WRITTEN_BY_MS;
/** Time for the close steps after the last request: flushing spans, ending the pool. */
const CLOSE_STEPS_MARGIN_MS = 5_000;
/**
 * How long a platform waits after SIGTERM before it sends SIGKILL: 30
 * seconds, the default on Azure Container Apps and Kubernetes, and the
 * `stop_grace_period` the compose file sets for the API (Docker's own
 * default is 10). GRACEFUL_STOP_LIMIT_MS must stay below it, so the server
 * exits on its own terms; a test checks both, and that compose matches.
 */
export const PLATFORM_STOP_GRACE_MS = 30_000;
/** How long a graceful stop may take: 28 seconds, below PLATFORM_STOP_GRACE_MS. */
export const GRACEFUL_STOP_LIMIT_MS = LONGEST_REQUEST_MS + CLOSE_STEPS_MARGIN_MS;

export interface GracefulStopOptions {
  /** Closes the server; for Fastify, `() => app.close()`. */
  close: () => Promise<unknown>;
  /** Ends the process; `process.exit` in the server, a recorder in tests. */
  exit: (code: number) => void;
  /** Where signals arrive; `process` in the server, an EventEmitter in tests. */
  signals: { on(signal: StopSignal, listener: () => void): unknown };
  log: {
    info(details: object, message: string): void;
    error(details: object, message: string): void;
  };
  /** How long closing may take before a forced exit; default GRACEFUL_STOP_LIMIT_MS. */
  limitMs?: number;
}

export function stopGracefullyOnSignals(options: GracefulStopOptions): void {
  const limitMs = options.limitMs ?? GRACEFUL_STOP_LIMIT_MS;
  let closing = false;
  let exited = false;
  let timer: NodeJS.Timeout | undefined;

  const exitOnce = (code: number): void => {
    if (exited) return;
    exited = true;
    if (timer) clearTimeout(timer);
    options.exit(code);
  };

  const onSignal = (signal: StopSignal): void => {
    if (closing) {
      options.log.error({ signal }, "second stop signal while closing; exiting now");
      exitOnce(EXIT_STOP_FAILED);
      return;
    }
    closing = true;
    options.log.info({ signal, limitMs }, "stop signal received; closing the server");
    timer = setTimeout(() => {
      options.log.error({ signal, limitMs }, "server did not close in time; exiting");
      exitOnce(EXIT_STOP_FAILED);
    }, limitMs);
    options.close().then(
      () => {
        options.log.info({ signal }, "server closed; exiting");
        exitOnce(EXIT_CLEAN);
      },
      (error: unknown) => {
        options.log.error({ signal, err: error }, "server close failed; exiting");
        exitOnce(EXIT_STOP_FAILED);
      },
    );
  };

  for (const signal of STOP_SIGNALS) options.signals.on(signal, () => onSignal(signal));
}

/**
 * While the server is closing, every reply that still goes out asks the client
 * to close its connection (`Connection: close`). Without it, a client that
 * keeps its connection open for the next request (HTTP keep-alive, what
 * browsers and `fetch` do) holds the server open after its request finished:
 * Node only drops connections that are idle at the moment closing starts, so
 * the stop would wait for GRACEFUL_STOP_LIMIT_MS and fail.
 */
export function closeConnectionsWhileStopping(app: FastifyInstance): void {
  let stopping = false;
  app.addHook("preClose", async () => {
    stopping = true;
  });
  app.addHook("onSend", async (_request, reply) => {
    if (stopping && !reply.raw.headersSent) reply.header("connection", "close");
  });
}
