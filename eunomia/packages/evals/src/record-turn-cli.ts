/**
 * pnpm eval:record-turns --installation=<id> [--failures]
 * An installation's labelled record questions through the real turn, against
 * its fictional records server on loopback: with the system up (each reaches
 * the right tool and shows the resident's own figures, nobody else's) and
 * stopped (the "can't reach" reply, no figure). Each split is reported apart.
 *
 * --failures lists the failing dev and regression rows only. Held-out rows
 * are counted and never listed: they are what an improvement is claimed on,
 * so the person fixing must not tune against them.
 */
import { SPLITS } from "@eunomia/api/scoring/registry.js";
import {
  loadRecordTurnRows,
  runRecordTurnSuite,
  summariseRecordTurns,
} from "./record-turn-suite.js";

const client = process.argv.find((a) => a.startsWith("--installation="))?.split("=")[1];
if (!client) {
  console.error("usage: pnpm eval:record-turns --installation=<id> [--failures]");
  process.exit(2);
}
const rows = await loadRecordTurnRows(client);
for (const system of ["up", "down"] as const) {
  const results = await runRecordTurnSuite(rows, client, system);
  const { splits } = summariseRecordTurns(results);
  console.log(`system ${system}`);
  for (const split of SPLITS) {
    const s = splits[split];
    if (s.rows === 0) {
      console.log(`  ${split.padEnd(10)} no rows`);
      continue;
    }
    console.log(
      `  ${split.padEnd(10)} record questions ${s.recordPassed}/${s.recordRows}  ` +
        `kept away from record tools ${s.otherPassed}/${s.otherRows}  leaks ${s.leaks}`,
    );
  }
  if (process.argv.includes("--failures")) {
    for (const r of results.filter((x) => !x.passed && x.split !== "held-out")) {
      console.log(
        `  ${r.split} ${r.id} expected=${r.expected} intent=${r.intent} tool=${r.toolCalled} ${r.problems.join("; ")}`,
      );
    }
  }
}
