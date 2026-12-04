/** `pnpm eval:degradation`: runs the degradation suite, prints a JSON report, fails on any scenario. */
import { runDegradationSuite } from "./degradation-suite.js";

const results = await runDegradationSuite();
console.log(JSON.stringify({ suite: "degradation", results }, null, 2));
if (results.some((r) => !r.passed)) process.exitCode = 1;
