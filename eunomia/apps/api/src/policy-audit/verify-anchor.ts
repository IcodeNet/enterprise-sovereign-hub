import { parseAnchorCliArgs } from "./anchor-cli-args.js";
import { runPolicyAuditCliWithParsedArgsAndJsonExit } from "./cli-fail.js";
import { verifyPolicyAuditAgainstLatestAnchor } from "./store.js";

await runPolicyAuditCliWithParsedArgsAndJsonExit(
  "anchor verification",
  parseAnchorCliArgs,
  async ({ auditPath, anchorPath }) => {
    const result = await verifyPolicyAuditAgainstLatestAnchor(auditPath, anchorPath);
    return {
      payload: { path: auditPath, anchorPath, ...result },
      ok: result.ok,
    };
  },
);
