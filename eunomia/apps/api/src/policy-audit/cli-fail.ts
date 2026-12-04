import process from "node:process";
import { parseFromProcessArgv } from "./cli-argv.js";
import { cliErrorMessage } from "./cli-error-message.js";

export function failPolicyAuditCli(action: string, error: unknown): never {
  process.stderr.write(`policy-audit ${action} failed: ${cliErrorMessage(error)}\n`);
  process.exit(2);
}

export function writePolicyAuditCliJson(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

export function exitPolicyAuditCliForVerification(ok: boolean): never {
  process.exit(ok ? 0 : 1);
}

interface PolicyAuditCliJsonExitResult {
  payload: unknown;
  ok: boolean;
}

export async function runPolicyAuditCliWithJsonExit(
  action: string,
  run: () => Promise<PolicyAuditCliJsonExitResult>,
): Promise<void> {
  await runPolicyAuditCliAction(action, async () => {
    const { payload, ok } = await run();
    writePolicyAuditCliJson(payload);
    exitPolicyAuditCliForVerification(ok);
  });
}

export async function runPolicyAuditCliWithParsedArgsAndJsonExit<TArgs>(
  action: string,
  parseArgs: (argv: string[]) => TArgs,
  run: (args: TArgs) => Promise<PolicyAuditCliJsonExitResult>,
): Promise<void> {
  await runPolicyAuditCliWithJsonExit(action, async () => run(parseFromProcessArgv(parseArgs)));
}

export async function runPolicyAuditCliAction(
  action: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error: unknown) {
    failPolicyAuditCli(action, error);
  }
}
