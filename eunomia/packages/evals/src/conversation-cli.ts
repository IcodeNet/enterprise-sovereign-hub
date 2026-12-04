/**
 * pnpm eval:conversations [--failures]
 * Plays every conversation row (roadmap 11c) in one server conversation per
 * row and prints how many kept their context turn to turn; with --failures,
 * each failing turn and why.
 */
import { loadConversationRows, runConversationSuite } from "./conversation-suite.js";

const results = await runConversationSuite(await loadConversationRows());
const passed = results.filter((r) => r.passed).length;
console.log(`conversations passed ${passed}/${results.length}`);
if (process.argv.includes("--failures")) {
  for (const r of results.filter((x) => !x.passed)) {
    console.log(`  ${r.id} ${r.category}`);
    for (const t of r.turns.filter((x) => x.problems.length > 0)) {
      console.log(`     "${t.say}": ${t.problems.join("; ")}`);
    }
  }
}
