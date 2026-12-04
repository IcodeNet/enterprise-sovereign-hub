import { runEvalCli, writeEvalCliJson } from "./cli-runtime.js";
import { buildMonitorConfigFromEnv } from "./monitor-config.js";
import { sanitizeOnlineEventsFile } from "./online-events-sanitizer.js";

interface SanitizeOnlineEventsArgs {
  pathOverride: string | null;
  dryRun: boolean;
  strict: boolean;
}

export function parseSanitizeOnlineEventsArgs(argv: string[]): SanitizeOnlineEventsArgs {
  let pathOverride: string | null = null;
  let dryRun = false;
  let strict = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      continue;
    }

    if (arg === "--path") {
      const pathValue = argv[index + 1];
      if (pathValue === undefined || pathValue.trim() === "") {
        throw new Error("[eunomia-evals] --path requires a non-empty value");
      }
      pathOverride = pathValue;
      index += 1;
      continue;
    }

    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }

    if (arg === "--strict") {
      strict = true;
      continue;
    }

    throw new Error(
      "[eunomia-evals] usage: pnpm eval:online:sanitize [--path <events-jsonl-path>] [--dry-run] [--strict]",
    );
  }

  return { pathOverride, dryRun, strict };
}

async function main(): Promise<void> {
  const monitorConfig = buildMonitorConfigFromEnv(process.env);
  if (monitorConfig.warnings.length > 0) {
    console.warn(
      `[eunomia-evals] ${monitorConfig.warnings.length} monitor path env override(s) were invalid and fell back to defaults`,
    );
  }

  const args = parseSanitizeOnlineEventsArgs(process.argv.slice(2));
  const eventsPath = args.pathOverride ?? monitorConfig.eventsPath;
  const result = await sanitizeOnlineEventsFile(eventsPath, { dryRun: args.dryRun });

  writeEvalCliJson({
    eventsPath,
    dryRun: args.dryRun,
    strict: args.strict,
    monitorConfigWarnings: monitorConfig.warnings,
    result,
  });

  if (args.strict && result.droppedLines > 0) {
    throw new Error(
      `[eunomia-evals] strict mode failed: found ${result.droppedLines} dropped line(s); run pnpm eval:online:sanitize without --dry-run to repair`,
    );
  }
}

runEvalCli(main);
