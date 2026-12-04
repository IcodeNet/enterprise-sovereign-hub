import { parseAnchorCliArgs } from "./anchor-cli-args.js";
import { runPolicyAuditCliWithParsedArgsAndJsonExit } from "./cli-fail.js";
import { writePolicyAuditAnchor } from "./store.js";

await runPolicyAuditCliWithParsedArgsAndJsonExit(
  "anchor write",
  parseAnchorCliArgs,
  async ({ auditPath, anchorPath }) => {
    const anchor = await writePolicyAuditAnchor(auditPath, anchorPath);
    return {
      payload: { path: auditPath, anchorPath, anchor },
      ok: true,
    };
  },
);
