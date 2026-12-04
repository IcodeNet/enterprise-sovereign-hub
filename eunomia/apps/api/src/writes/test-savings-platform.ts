/**
 * For tests only: the real server, bound by a tools.json to the fictional
 * savings platform (dev/savings-platform.ts) on loopback, so a write's card
 * and its confirmation run end to end (docs/platform-tools.md, Writes). The
 * platform's answers can be made to fail on purpose (failNext).
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { formatIsoDate } from "../agent/eunomia-agent.js";
import { domainPack } from "../domain/domain-pack.js";
import { createRecordsServer } from "../dev/records-server.js";
import { giveNoticeHandler, savingsPlatformFiles } from "../dev/savings-platform.js";
import {
  loadToolBindings,
  platformSavingsSource,
  platformWriteSink,
} from "../platform/tool-bindings.js";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";

const SECRET = "w".repeat(40);
/** The card counts notice from today, and so does the fictional platform. */
export const TODAY = new Date().toISOString().slice(0, 10);
export const in90Days = (() => {
  const date = new Date(`${TODAY}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 90);
  return formatIsoDate(date.toISOString().slice(0, 10));
})();
const HOST = "platform.testsavings.example";
const PATHS = { accounts: "/v1/accounts", products: "/v1/products", notice: "/v1/notice" };
const toolsFile = (undoable = false) => ({
  version: 1,
  secret: "TEST_WRITES_TOOLS_KEY",
  hosts: [HOST],
  tools: {
    listAccounts: { url: `https://${HOST}${PATHS.accounts}` },
    listProducts: { url: `https://${HOST}${PATHS.products}` },
    giveNotice: { url: `https://${HOST}${PATHS.notice}`, undoable },
  },
});

export type Notice = ReturnType<typeof giveNoticeHandler>;
export type Failure = "lost" | "down" | "noEcho";
export interface Harness {
  app: ReturnType<typeof buildApp>;
  notice: Notice;
  /** Bodies the platform's notice endpoint received. */
  sent: Array<Record<string, unknown>>;
  /**
   * Makes the platform's next answers fail as given: after acting ("lost"),
   * before ("down"), or acting but leaving out the part it acted on ("noEcho").
   */
  failNext(mode: Failure, times?: number): void;
}

export async function withHarness(
  run: (h: Harness) => Promise<void>,
  options: { undoable?: boolean; app?: Partial<Parameters<typeof buildApp>[0]> } = {},
) {
  const notice = giveNoticeHandler(PATHS.notice, { today: () => TODAY });
  const sent: Array<Record<string, unknown>> = [];
  let failing: { mode: Failure; times: number } | null = null;
  const handler = {
    ...notice,
    answer(customerId: string, body: Record<string, unknown>) {
      sent.push(body);
      if (failing?.mode === "down") {
        if (--failing.times <= 0) failing = null;
        return { broken: true };
      }
      const answer = notice.answer(customerId, body);
      if (failing?.mode === "noEcho") {
        if (--failing.times <= 0) failing = null;
        const { amountMinorUnits: _left, ...rest } = answer as Record<string, unknown>;
        return rest;
      }
      if (failing?.mode === "lost") {
        if (--failing.times <= 0) failing = null;
        // The platform acted, but its answer did not reach us in a shape we could trust.
        return { status: "maybe" };
      }
      return answer;
    },
  };
  const server: Server = createRecordsServer({
    secret: SECRET,
    files: savingsPlatformFiles(PATHS),
    writes: [handler],
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const env: NodeJS.ProcessEnv = {
    EUNOMIA_INSTALLATION: "testsavings",
    TEST_WRITES_TOOLS_KEY: SECRET,
    EUNOMIA_TOOLS_LOCAL_HOSTS: `${HOST}=127.0.0.1:${port}`,
  };
  try {
    await withTempDir("eunomia-writes-", async (dir) => {
      mkdirSync(join(dir, "testsavings"), { recursive: true });
      writeFileSync(
        join(dir, "testsavings", "tools.json"),
        JSON.stringify(toolsFile(options.undoable)),
      );
      const loaded = loadToolBindings(domainPack("savings"), env, dir);
      assert.deepEqual(loaded.errors, []);
      const app = buildApp({
        logger: false,
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
        conversationStorePath: join(dir, "conversations.json"),
        writeStorePath: join(dir, "writes.json"),
        platformWrites: {
          sink: platformWriteSink(loaded, env),
          savingsFor: platformSavingsSource(loaded, env),
        },
        ...options.app,
      });
      try {
        await run({
          app,
          notice,
          sent,
          failNext: (mode, times = 1) => (failing = { mode, times }),
        });
      } finally {
        await app.close();
      }
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
