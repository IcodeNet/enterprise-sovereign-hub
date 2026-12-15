/**
 * Readiness (design review section 4): /health says the process is up;
 * /ready says it can serve turns safely. A dependency that a turn must not
 * run without (the audit store above all: no audit row, no turn) makes /ready
 * fail, so a load balancer stops sending traffic while /health keeps the
 * process alive. Checks never write: they only confirm a store is usable.
 */
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { dirname } from "node:path";

/** "ok", or why a file-backed store cannot be used. */
export async function checkFileStore(path: string): Promise<string> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return "not a file";
    await access(path, constants.R_OK | constants.W_OK);
    return "ok";
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") return "not readable or writable";
  }
  // Not created yet: fine if its folder can be written.
  try {
    await access(dirname(path), constants.W_OK);
    return "ok";
  } catch {
    return "folder not writable";
  }
}

/**
 * How to check one store: the path of a file-backed store, or a function
 * for a store kept somewhere else (PostgreSQL), returning "ok…" or why not.
 * Each store is checked where it really lives: a database store is never
 * judged by the file it would use without a database.
 */
export type StoreCheck = string | (() => Promise<string>);

function check(store: StoreCheck): Promise<string> {
  return typeof store === "string" ? checkFileStore(store) : store();
}

export async function readiness(
  stores: {
    auditStore: StoreCheck;
    approvalStore: StoreCheck;
    traceStore: StoreCheck;
  },
  /** A real read of the account data through its tool (schema-checked); no customer data, no cost. */
  accountData: () => Promise<string> = async () => "ok (in-process)",
) {
  // All at once, so a slow store adds its wait once, not once per store.
  const [auditStore, approvalStore, traceStore, accountDataResult] = await Promise.all([
    check(stores.auditStore),
    check(stores.approvalStore),
    check(stores.traceStore),
    accountData(),
  ]);
  const checks: Record<string, string> = {
    auditStore,
    approvalStore,
    traceStore,
    // Loaded at start-up: the server refuses to start without a token map.
    identity: "ok",
    accountData: accountDataResult,
  };
  const ready = Object.values(checks).every((value) => value.startsWith("ok"));
  return { ready, checks };
}
