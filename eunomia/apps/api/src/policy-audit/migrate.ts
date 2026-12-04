import { resolve } from "node:path";
import { consumeBooleanFlag, consumePathValueFlag, parseSinglePathCliArgs } from "./cli-argv.js";
import { runPolicyAuditCliWithParsedArgsAndJsonExit } from "./cli-fail.js";
import { resolvePolicyAuditPath } from "./default-paths.js";
import { migrateLegacyPolicyAuditChain, verifyPolicyAuditChain } from "./store.js";

interface ParsedArgs {
  auditPath: string;
  backupPath?: string;
  createBackup: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  let createBackup = true;
  let backupPath: string | undefined;
  const positional = parseSinglePathCliArgs(argv, (args, index) => {
    const consumedNoBackup = consumeBooleanFlag(args, index, "--no-backup", () => {
      createBackup = false;
    });
    if (consumedNoBackup !== undefined) {
      return consumedNoBackup;
    }

    return consumePathValueFlag(args, index, "--backup", (value) => {
      backupPath = resolve(value);
    });
  });

  if (backupPath !== undefined && positional.length === 0) {
    throw new Error("when using --backup, provide an explicit audit file path");
  }

  return {
    auditPath: resolvePolicyAuditPath(positional[0]),
    backupPath,
    createBackup,
  };
}

await runPolicyAuditCliWithParsedArgsAndJsonExit(
  "migration",
  parseArgs,
  async ({ auditPath, createBackup, backupPath }) => {
    const migration = await migrateLegacyPolicyAuditChain(auditPath, {
      createBackup,
      backupPath,
    });
    const verification = await verifyPolicyAuditChain(auditPath);

    return {
      payload: {
        path: auditPath,
        migration,
        verification,
      },
      ok: verification.ok,
    };
  },
);
