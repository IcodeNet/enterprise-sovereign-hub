import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseOnlineEventsText } from "./online-events-log.js";

export interface OnlineEventsSanitizeResult {
  path: string;
  missingFile: boolean;
  totalNonEmptyLines: number;
  keptEvents: number;
  droppedLines: number;
  wouldRewrite: boolean;
  rewritten: boolean;
}

export interface OnlineEventsSanitizeOptions {
  dryRun?: boolean;
}

function countNonEmptyLines(content: string): number {
  let count = 0;
  for (const rawLine of content.split("\n")) {
    if (rawLine.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

function buildSanitizedJsonl(events: unknown[]): string {
  if (events.length === 0) {
    return "";
  }

  return `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
}

export async function sanitizeOnlineEventsFile(
  path: string,
  options: OnlineEventsSanitizeOptions = {},
): Promise<OnlineEventsSanitizeResult> {
  try {
    const content = await readFile(path, "utf8");
    const parsed = parseOnlineEventsText(content);
    const sanitizedContent = buildSanitizedJsonl(parsed.events);
    const wouldRewrite = sanitizedContent !== content;
    const rewritten = wouldRewrite && options.dryRun !== true;

    if (rewritten) {
      await writeFile(path, sanitizedContent, "utf8");
    }

    return {
      path,
      missingFile: false,
      totalNonEmptyLines: countNonEmptyLines(content),
      keptEvents: parsed.events.length,
      droppedLines: parsed.invalidLineCount,
      wouldRewrite,
      rewritten,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      await mkdir(dirname(path), { recursive: true });
      return {
        path,
        missingFile: true,
        totalNonEmptyLines: 0,
        keptEvents: 0,
        droppedLines: 0,
        wouldRewrite: false,
        rewritten: false,
      };
    }

    throw error;
  }
}
