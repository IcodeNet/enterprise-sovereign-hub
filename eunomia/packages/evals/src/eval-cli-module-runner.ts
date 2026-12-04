import { spawn } from "node:child_process";
import type { EvalCliRun } from "./full-gate-decision.js";

export function parseEvalCliJson(stdout: string, modulePath: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("output was not a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown parse error";
    throw new Error(`[eunomia-evals] failed to parse ${modulePath} output: ${reason}`, {
      cause: error,
    });
  }
}

export async function runEvalCliModule(
  modulePath: string,
  args: string[] = [],
): Promise<EvalCliRun> {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", modulePath, ...args], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (error) => {
      reject(error);
    });

    child.on("close", (code) => {
      const normalizedStdout = stdout.trim();
      const normalizedStderr = stderr.trim();
      if (normalizedStderr.length > 0) {
        console.warn(normalizedStderr);
      }

      if (normalizedStdout.length === 0) {
        reject(new Error(`[eunomia-evals] ${modulePath} produced no JSON output`));
        return;
      }

      try {
        const payload = parseEvalCliJson(normalizedStdout, modulePath);
        resolve({
          modulePath,
          args,
          exitCode: code ?? 1,
          stdout: normalizedStdout,
          stderr: normalizedStderr,
          payload,
        });
      } catch (error) {
        reject(error);
      }
    });
  });
}
