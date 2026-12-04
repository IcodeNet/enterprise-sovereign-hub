import process from "node:process";
import { resolve } from "node:path";

export const DEFAULT_POLICY_AUDIT_PATH = "data/policy-audit.jsonl";
export const DEFAULT_POLICY_AUDIT_ANCHOR_PATH = "data/policy-audit.anchor.jsonl";

function resolvePathFromArgOrEnv(
  pathArg: string | undefined,
  envPath: string | undefined,
  defaultPath: string,
): string {
  return resolve(pathArg ?? envPath ?? defaultPath);
}

export function resolvePolicyAuditPath(pathArg?: string): string {
  return resolvePathFromArgOrEnv(
    pathArg,
    process.env.EUNOMIA_POLICY_AUDIT_PATH,
    DEFAULT_POLICY_AUDIT_PATH,
  );
}

export function resolvePolicyAuditAnchorPath(pathArg?: string): string {
  return resolvePathFromArgOrEnv(
    pathArg,
    process.env.EUNOMIA_POLICY_AUDIT_ANCHOR_PATH,
    DEFAULT_POLICY_AUDIT_ANCHOR_PATH,
  );
}
