import { spawn } from "node:child_process";
import assert from "node:assert/strict";

export interface PolicyAuditCliRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface PolicyAuditCliIssue {
  reason: string;
}

export interface PolicyAuditCliLineIssue extends PolicyAuditCliIssue {
  line: number;
}

export interface PolicyAuditCliVerificationPayload {
  ok: boolean;
  issues: PolicyAuditCliIssue[];
}

export interface PolicyAuditCliVerifyPayload extends PolicyAuditCliVerificationPayload {
  entries: number;
}

export interface PolicyAuditCliAnchorVerifyPayload extends PolicyAuditCliVerificationPayload {
  anchoredEntries: number;
}

export interface PolicyAuditCliAnchorVerifyLineIssuesPayload {
  ok: boolean;
  anchoredEntries: number;
  issues: PolicyAuditCliLineIssue[];
}

export interface PolicyAuditCliAnchorWritePayload {
  anchorPath: string;
}

export interface PolicyAuditCliMigratePayload {
  path: string;
  migration: {
    migratedEntries: number;
    backupPath: string | null;
  };
  verification: {
    ok: boolean;
  };
}

export interface PolicyAuditCliMigrateVerificationPayload {
  migration: {
    backupPath: string | null;
  };
  verification: {
    ok: boolean;
  };
}

export function assertPolicyAuditCliMigrateVerificationOk(
  payload: PolicyAuditCliMigratePayload | PolicyAuditCliMigrateVerificationPayload,
): void {
  assert.equal(payload.verification.ok, true);
}

export function assertPolicyAuditCliMigratePath(
  payload: PolicyAuditCliMigratePayload,
  expectedPath: string,
): void {
  assert.equal(payload.path, expectedPath);
}

export function assertPolicyAuditCliAnchorPath(
  payload: PolicyAuditCliAnchorWritePayload,
  expectedPath: string,
): void {
  assert.equal(payload.anchorPath, expectedPath);
}

export function assertPolicyAuditCliMigratedEntries(
  payload: PolicyAuditCliMigratePayload,
  expectedMigratedEntries: number,
): void {
  assert.equal(payload.migration.migratedEntries, expectedMigratedEntries);
}

export function assertPolicyAuditCliMigrateBackupPath(
  payload: PolicyAuditCliMigratePayload | PolicyAuditCliMigrateVerificationPayload,
  expectedBackupPath: string | null,
): void {
  assert.equal(payload.migration.backupPath, expectedBackupPath);
}

export function assertPolicyAuditCliMigrateBackupPathPresent(
  payload: PolicyAuditCliMigratePayload | PolicyAuditCliMigrateVerificationPayload,
): string {
  assert.equal(typeof payload.migration.backupPath, "string");
  assert.ok((payload.migration.backupPath as string).length > 0);
  return payload.migration.backupPath as string;
}

export function runPolicyAuditCli(
  script: string,
  args: string[],
  cwd: string,
  envOverrides: Record<string, string | undefined> = {},
): Promise<PolicyAuditCliRunResult> {
  return new Promise((resolveResult) => {
    const child = spawn("node", ["--import", "tsx", script, ...args], {
      cwd,
      env: { ...process.env, ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });

    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });

    child.on("close", (code) => {
      resolveResult({ code, stdout, stderr });
    });
  });
}

export function runPolicyAuditVerifyCli(
  args: string[],
  cwd: string,
): Promise<PolicyAuditCliRunResult> {
  return runPolicyAuditCli("src/policy-audit/verify.ts", args, cwd);
}

export async function runPolicyAuditVerifyCliAndParse<T>(
  args: string[],
  cwd: string,
  expectedCode: number,
): Promise<T> {
  const result = await runPolicyAuditVerifyCli(args, cwd);
  return assertPolicyAuditCliExitAndParse<T>(result, expectedCode);
}

export function runPolicyAuditVerifyCliSuccessAndParse<T>(args: string[], cwd: string): Promise<T> {
  return runPolicyAuditVerifyCliAndParse<T>(args, cwd, 0);
}

export function runPolicyAuditVerifyCliFailureAndParse<T>(args: string[], cwd: string): Promise<T> {
  return runPolicyAuditVerifyCliAndParse<T>(args, cwd, 1);
}

export function runPolicyAuditMigrateCli(
  args: string[],
  cwd: string,
): Promise<PolicyAuditCliRunResult> {
  return runPolicyAuditCli("src/policy-audit/migrate.ts", args, cwd);
}

export async function runPolicyAuditMigrateCliAndParse<T>(
  args: string[],
  cwd: string,
  expectedCode: number,
): Promise<T> {
  const result = await runPolicyAuditMigrateCli(args, cwd);
  return assertPolicyAuditCliExitAndParse<T>(result, expectedCode);
}

export function runPolicyAuditMigrateCliSuccessAndParse<T>(
  args: string[],
  cwd: string,
): Promise<T> {
  return runPolicyAuditMigrateCliAndParse<T>(args, cwd, 0);
}

export async function runPolicyAuditMigrateCliSuccess(
  args: string[],
  cwd: string,
): Promise<PolicyAuditCliRunResult> {
  const result = await runPolicyAuditMigrateCli(args, cwd);
  assertPolicyAuditCliExitSuccess(result);
  return result;
}

export function runPolicyAuditAnchorCli(
  args: string[],
  cwd: string,
  envOverrides: Record<string, string | undefined> = {},
): Promise<PolicyAuditCliRunResult> {
  return runPolicyAuditCli("src/policy-audit/anchor.ts", args, cwd, envOverrides);
}

export async function runPolicyAuditAnchorCliSuccess(
  args: string[],
  cwd: string,
  envOverrides: Record<string, string | undefined> = {},
): Promise<PolicyAuditCliRunResult> {
  const result = await runPolicyAuditAnchorCli(args, cwd, envOverrides);
  assertPolicyAuditCliExitSuccess(result);
  return result;
}

export async function runPolicyAuditAnchorCliAndParse<T>(
  args: string[],
  cwd: string,
  expectedCode: number,
  envOverrides: Record<string, string | undefined> = {},
): Promise<T> {
  const result = await runPolicyAuditAnchorCli(args, cwd, envOverrides);
  return assertPolicyAuditCliExitAndParse<T>(result, expectedCode);
}

export function runPolicyAuditAnchorCliSuccessAndParse<T>(
  args: string[],
  cwd: string,
  envOverrides: Record<string, string | undefined> = {},
): Promise<T> {
  return runPolicyAuditAnchorCliAndParse<T>(args, cwd, 0, envOverrides);
}

export function runPolicyAuditVerifyAnchorCli(
  args: string[],
  cwd: string,
  envOverrides: Record<string, string | undefined> = {},
): Promise<PolicyAuditCliRunResult> {
  return runPolicyAuditCli("src/policy-audit/verify-anchor.ts", args, cwd, envOverrides);
}

export async function runPolicyAuditVerifyAnchorCliAndParse<T>(
  args: string[],
  cwd: string,
  expectedCode: number,
  envOverrides: Record<string, string | undefined> = {},
): Promise<T> {
  const result = await runPolicyAuditVerifyAnchorCli(args, cwd, envOverrides);
  return assertPolicyAuditCliExitAndParse<T>(result, expectedCode);
}

export function runPolicyAuditVerifyAnchorCliSuccessAndParse<T>(
  args: string[],
  cwd: string,
  envOverrides: Record<string, string | undefined> = {},
): Promise<T> {
  return runPolicyAuditVerifyAnchorCliAndParse<T>(args, cwd, 0, envOverrides);
}

export function runPolicyAuditVerifyAnchorCliFailureAndParse<T>(
  args: string[],
  cwd: string,
  envOverrides: Record<string, string | undefined> = {},
): Promise<T> {
  return runPolicyAuditVerifyAnchorCliAndParse<T>(args, cwd, 1, envOverrides);
}

export function parsePolicyAuditCliJson<T>(stdout: string): T {
  return JSON.parse(stdout) as T;
}

export function assertPolicyAuditCliExitCode(
  result: PolicyAuditCliRunResult,
  expectedCode: number,
): void {
  assert.equal(result.code, expectedCode, result.stderr);
}

export function assertPolicyAuditCliExitSuccess(result: PolicyAuditCliRunResult): void {
  assertPolicyAuditCliExitCode(result, 0);
}

export function assertPolicyAuditCliExitStderrMatch(
  result: PolicyAuditCliRunResult,
  expectedCode: number,
  expectedStderr: RegExp,
): void {
  assertPolicyAuditCliExitCode(result, expectedCode);
  assert.match(result.stderr, expectedStderr);
}

export function assertPolicyAuditCliRejected(
  result: PolicyAuditCliRunResult,
  expectedStderr: RegExp,
): void {
  assertPolicyAuditCliExitStderrMatch(result, 2, expectedStderr);
}

export function assertPolicyAuditCliRejectedUnknownFlag(result: PolicyAuditCliRunResult): void {
  assertPolicyAuditCliRejected(result, /unknown flag/i);
}

export function assertPolicyAuditCliRejectedExtraPositionalPath(
  result: PolicyAuditCliRunResult,
): void {
  assertPolicyAuditCliRejected(result, /expected at most one positional path argument/i);
}

export function assertPolicyAuditCliRejectedMissingPathValue(
  result: PolicyAuditCliRunResult,
  flagName: "--anchor" | "--backup",
): void {
  assertPolicyAuditCliRejected(
    result,
    new RegExp(`${flagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} requires a path value`, "i"),
  );
}

export function assertPolicyAuditCliRejectedMissingExplicitAuditPath(
  result: PolicyAuditCliRunResult,
): void {
  assertPolicyAuditCliRejected(result, /provide an explicit audit file path/i);
}

export function assertPolicyAuditCliRejectedMigrationFailed(result: PolicyAuditCliRunResult): void {
  assertPolicyAuditCliRejected(result, /policy-audit migration failed:/i);
}

export function assertPolicyAuditCliExitAndParse<T>(
  result: PolicyAuditCliRunResult,
  expectedCode: number,
): T {
  assertPolicyAuditCliExitCode(result, expectedCode);
  return parsePolicyAuditCliJson<T>(result.stdout);
}
