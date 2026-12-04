/**
 * Record questions through the real turn (docs/platform-tools.md, "Open after
 * step 6"): a platform's labelled questions, each marked with the record tool
 * that should answer it or none, asked as that installation against the
 * fictional records server over loopback, signed exactly as in production.
 *
 * Each turn is scored by the shared scorer (`apps/api/src/scoring/record-row.ts`),
 * the same one the Scenario Player uses: routing, the resident's own figures
 * (from the platform's records files, never from the rows), and no other
 * resident's figure.
 *
 * The suite runs twice: with the records system up, and with it stopped,
 * where every record row must get the "can't reach your account details"
 * reply and show none of the resident's figures (no guessed value).
 */
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRecordsServer, readRecordsFolder } from "@eunomia/api/dev/records-server.js";
import { resolveLocale } from "@eunomia/api/domain/locale.js";
import {
  scoreRecordRow,
  type RecordRow,
  type RecordSpecView,
  type ScoredRecords,
  type ScoredTurnBody,
} from "@eunomia/api/scoring/record-row.js";
import { splitOf, SPLITS, type Split } from "@eunomia/api/scoring/registry.js";
import { activeRows } from "./dataset-rows.js";
import { chatTurn, withApp } from "./turn-harness.js";

export type RecordTurnRow = RecordRow;

export { shownAs, UNREACHABLE } from "@eunomia/api/scoring/record-row.js";

export interface RecordTurnResult {
  id: string;
  kind: string;
  split: Split;
  expected: string | null;
  intent: string;
  toolCalled: string | null;
  routed: boolean;
  facts: boolean;
  leak: boolean;
  passed: boolean;
  /** The record's values missing from the reply, or other residents' values found in it. */
  problems: string[];
}

const CLIENTS = new URL("../../../clients/", import.meta.url);
const DOMAINS = new URL("../../../domains/", import.meta.url);

export async function loadRecordTurnRows(client: string): Promise<RecordTurnRow[]> {
  const text = await readFile(new URL(`${client}/datasets/record-turns.jsonl`, CLIENTS), "utf8");
  const rows = activeRows(
    text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as RecordTurnRow),
  );
  rows.forEach(splitOf);
  return rows;
}

async function installationPieces(client: string) {
  const instance = JSON.parse(
    await readFile(new URL(`${client}/instance.json`, CLIENTS), "utf8"),
  ) as { domain: string; locale?: Record<string, unknown> };
  const pack = JSON.parse(
    await readFile(new URL(`${instance.domain}/pack.json`, DOMAINS), "utf8"),
  ) as { records?: Record<string, RecordSpecView>; locale?: Record<string, unknown> };
  const files = readRecordsFolder(new URL(`${client}/records/`, CLIENTS).pathname);
  const bindings = JSON.parse(await readFile(new URL(`${client}/tools.json`, CLIENTS), "utf8")) as {
    secret: string;
    hosts: string[];
  };
  return {
    specs: pack.records ?? {},
    // Values written as this installation's replies write them (fix 8).
    language: resolveLocale({ domain: pack.locale, platform: instance.locale }).locale.language,
    files,
    scored: files as unknown as ScoredRecords[],
    bindings,
  };
}

/**
 * Runs as `client`'s installation with its records server on loopback.
 * The records source is read once per process, so the installation, its
 * signing key and the loopback route are set before the app first loads;
 * a process runs one installation's record suite.
 */
export async function runRecordTurnSuite(
  rows: RecordTurnRow[],
  client: string,
  system: "up" | "down",
): Promise<RecordTurnResult[]> {
  const { specs, files, scored, bindings, language } = await installationPieces(client);
  if (records && records.client !== client) {
    throw new Error(`this process already runs ${records.client}'s record suite`);
  }
  if (!records) {
    const secret = `local-record-eval-key-${client}`.padEnd(48, "x");
    process.env[bindings.secret] = secret;
    const server = createRecordsServer({ secret, files });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    records = { client, server, port };
    process.env.EUNOMIA_INSTALLATION = client;
    process.env.EUNOMIA_TOOLS_LOCAL_HOSTS = bindings.hosts
      .map((host) => `${host}=127.0.0.1:${port}`)
      .join(",");
  }
  await setSystem(records, system);
  try {
    return await withApp(
      { devTools: true, rateLimit: { maxPerWindow: 100_000, windowMs: 60_000 } },
      async (app) => {
        const results: RecordTurnResult[] = [];
        for (const row of rows) {
          const { body } = await chatTurn<ScoredTurnBody>(app, `demo-${row.input.customer}`, {
            message: row.input.question,
          });
          const score = scoreRecordRow(row, body, { specs, records: scored, system, language });
          results.push({
            id: row.id,
            kind: row.metadata.kind,
            split: splitOf(row),
            expected: row.expected_output.recordTool,
            intent: body.intent ?? "",
            toolCalled: body.toolCalled ?? null,
            ...score,
          });
        }
        return results;
      },
    );
  } finally {
    await setSystem(records, "down");
  }
}

/** One records server per process, on one port: the turn reads its route once per process. */
let records: { client: string; server: Server; port: number } | null = null;

async function setSystem(
  current: { server: Server; port: number },
  system: "up" | "down",
): Promise<void> {
  const { server, port } = current;
  if (system === "up" && !server.listening) {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  }
  if (system === "down" && server.listening) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const counts = (results: RecordTurnResult[]) => ({
  rows: results.length,
  recordRows: results.filter((r) => r.expected !== null).length,
  recordPassed: results.filter((r) => r.expected !== null && r.passed).length,
  otherRows: results.filter((r) => r.expected === null).length,
  otherPassed: results.filter((r) => r.expected === null && r.passed).length,
  leaks: results.filter((r) => r.leak).length,
  passed: results.filter((r) => r.passed).length,
});

/** The whole run, and each split apart: an improvement is claimed on held-out only. */
export const summariseRecordTurns = (results: RecordTurnResult[]) => ({
  ...counts(results),
  splits: Object.fromEntries(
    SPLITS.map((split) => [split, counts(results.filter((r) => r.split === split))]),
  ) as Record<Split, ReturnType<typeof counts>>,
});
