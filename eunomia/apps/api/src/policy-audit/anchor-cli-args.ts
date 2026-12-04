import { consumePathValueFlag, parseSinglePathCliArgs } from "./cli-argv.js";
import { resolvePolicyAuditAnchorPath, resolvePolicyAuditPath } from "./default-paths.js";

export interface AnchorCliArgs {
  auditPath: string;
  anchorPath: string;
}

export function parseAnchorCliArgs(argv: string[]): AnchorCliArgs {
  let anchorPathArg: string | undefined;

  const positional = parseSinglePathCliArgs(argv, (args, index) => {
    return consumePathValueFlag(args, index, "--anchor", (value) => {
      anchorPathArg = value;
    });
  });

  return {
    auditPath: resolvePolicyAuditPath(positional[0]),
    anchorPath: resolvePolicyAuditAnchorPath(anchorPathArg),
  };
}
