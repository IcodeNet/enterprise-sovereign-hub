import { consumeBooleanFlag, parseSinglePathCliArgs } from "./cli-argv.js";
import { runPolicyAuditCliWithParsedArgsAndJsonExit } from "./cli-fail.js";
import { resolvePolicyAuditPath } from "./default-paths.js";
import { verifyPolicyAuditChain } from "./store.js";

function parseVerifyCliArgs(argv: string[]): { auditPath: string; allowMissing: boolean } {
  let allowMissing = false;
  const positional = parseSinglePathCliArgs(argv, (args, index) => {
    return consumeBooleanFlag(args, index, "--allow-missing", () => {
      allowMissing = true;
    });
  });

  return {
    auditPath: resolvePolicyAuditPath(positional[0]),
    allowMissing,
  };
}

await runPolicyAuditCliWithParsedArgsAndJsonExit(
  "verification",
  parseVerifyCliArgs,
  async ({ auditPath, allowMissing }) => {
    const result = await verifyPolicyAuditChain(auditPath, { allowMissing });
    return {
      payload: { path: auditPath, ...result },
      ok: result.ok,
    };
  },
);
