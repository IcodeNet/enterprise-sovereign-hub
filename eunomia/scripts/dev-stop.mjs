/**
 * pnpm dev:stop
 * Stops the servers `pnpm dev` started (owner ask 2026-11-06): the API
 * (PORT, default 8787) and the web app (EUNOMIA_DEV_WEB_PORT, default
 * 3000). Stopping only the process on a port is not enough: `tsx watch`
 * would start the API again and `scripts/dev.mjs` would keep running. So
 * each listener is followed up to the `scripts/dev.mjs` that started it,
 * and that whole chain is stopped, politely first (SIGTERM), then for good
 * after 5 seconds. Nothing else is touched: not Langfuse, not Postgres, not
 * an end-to-end run on its own ports.
 */
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

/** One process from `ps`: its id, its parent and its command line. */
export function parseProcessTable(text) {
  return text
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
}

/**
 * The processes to stop: each listener, and its parents up to and
 * including the `scripts/dev.mjs` that started it (never past it, so the
 * shell or the editor that ran `pnpm dev` is left alone). A listener with
 * no dev.mjs above it (started some other way) is stopped on its own.
 */
export function processesToStop(table, listeners) {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const stop = new Set();
  for (const pid of listeners) {
    const chain = [];
    let current = byPid.get(pid);
    while (current) {
      chain.push(current.pid);
      if (/scripts\/dev\.mjs/.test(current.command)) break;
      current = byPid.get(current.ppid);
    }
    const reachedDev = current && /scripts\/dev\.mjs/.test(current.command);
    for (const id of reachedDev ? chain : [pid]) stop.add(id);
    // The launcher's other children (the other server, the watcher) go with it.
    if (reachedDev) {
      for (const p of table) if (chainIncludesAncestor(p, current.pid, byPid)) stop.add(p.pid);
    }
  }
  return [...stop];
}

function chainIncludesAncestor(process, ancestorPid, byPid) {
  let current = byPid.get(process.ppid);
  while (current) {
    if (current.pid === ancestorPid) return true;
    current = byPid.get(current.ppid);
  }
  return false;
}

function listenersOn(port) {
  try {
    return execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const ports = [
    Number(process.env.PORT ?? 8787),
    Number(process.env.EUNOMIA_DEV_WEB_PORT ?? 3000),
  ];
  const listeners = ports.flatMap(listenersOn);
  if (listeners.length === 0) {
    console.log(`No dev server is listening on ${ports.join(" or ")}.`);
    process.exit(0);
  }
  const table = parseProcessTable(
    execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" }),
  );
  const targets = processesToStop(table, listeners).filter((pid) => pid !== process.pid);
  for (const pid of targets) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
  for (let i = 0; i < 10 && targets.some(alive); i += 1) await sleep(500);
  const stubborn = targets.filter(alive);
  for (const pid of stubborn) process.kill(pid, "SIGKILL");
  const still = ports.flatMap(listenersOn);
  console.log(
    `Stopped ${targets.length} dev process(es) on ${ports.join(" and ")}${stubborn.length ? ` (${stubborn.length} needed SIGKILL)` : ""}.` +
      (still.length ? ` Still listening: ${still.join(", ")}.` : ""),
  );
  process.exit(still.length ? 1 : 0);
}
