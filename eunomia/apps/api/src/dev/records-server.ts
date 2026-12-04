/**
 * A fictional platform's records system, for local development and tests
 * only (docs/platform-tools.md, step 4). It does what a real platform's
 * endpoint must: refuses any request whose signature does not check (or is
 * older than five minutes), answers only the tool registered for the path,
 * and only for the customer named in the signed body.
 *
 * Its data: `clients/<id>/records/*.json`, each naming its tool, its path
 * and an answer per customer. All fictional. A write (giving notice) is a
 * handler instead of a file: it answers from the signed body, and keeps
 * what it did, as a platform must, so the same key gets the same answer.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { verifySignedBody } from "../platform/outbound.js";

export interface RecordsFile {
  tool: string;
  path: string;
  customers: Record<string, unknown>;
}

/** Every records file in the folder; none: an empty list. */
export function readRecordsFolder(folder: string): RecordsFile[] {
  let names: string[] = [];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  return names.map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as RecordsFile);
}

/** A write the fictional platform makes: the signed body in, its answer out. */
export interface WriteHandler {
  tool: string;
  path: string;
  answer(customerId: string, body: Record<string, unknown>): unknown;
}

const MAX_BODY = 4096;

export function createRecordsServer(options: {
  secret: string;
  files: RecordsFile[];
  writes?: WriteHandler[];
}): Server {
  const byPath = new Map<string, RecordsFile | WriteHandler>([
    ...options.files.map((file) => [file.path, file] as const),
    ...(options.writes ?? []).map((write) => [write.path, write] as const),
  ]);
  return createServer((req, res) => {
    const answer = (status: number, body: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const file = byPath.get(req.url ?? "");
    if (req.method !== "POST" || !file) return answer(404, { error: "not found" });
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
      if (body.length > MAX_BODY) req.destroy();
    });
    req.on("end", () => {
      const signature = String(req.headers["eunomia-signature"] ?? "");
      if (!verifySignedBody(signature, body, options.secret)) {
        return answer(401, { error: "signature" });
      }
      let parsed: { tool?: unknown; customer_id?: unknown } & Record<string, unknown>;
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        return answer(400, { error: "body" });
      }
      if (parsed.tool !== file.tool) return answer(400, { error: "tool" });
      if ("answer" in file) {
        if (typeof parsed.customer_id !== "string") return answer(400, { error: "customer" });
        return answer(200, file.answer(parsed.customer_id, parsed));
      }
      const record =
        typeof parsed.customer_id === "string" ? file.customers[parsed.customer_id] : undefined;
      if (record === undefined) return answer(404, { error: "no such customer" });
      return answer(200, record);
    });
  });
}
