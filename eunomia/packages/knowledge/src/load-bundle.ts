/**
 * Reads a client bundle folder (instance.json, corpus/*.md, links.json if
 * present) into the setup check's input. Reading only: the check decides
 * whether the bundle may be used.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BundleInput, BundleLink } from "./setup-check.js";

export async function loadBundle(dir: string): Promise<BundleInput & { clientId: string }> {
  const instance = JSON.parse(await readFile(join(dir, "instance.json"), "utf8")) as {
    clientId: string;
    placeholders: Record<string, string>;
  };
  const names = (await readdir(join(dir, "corpus"))).filter((n) => n.endsWith(".md")).sort();
  const documents = await Promise.all(
    names.map(async (name) => ({
      id: name.replace(/\.md$/, ""),
      text: await readFile(join(dir, "corpus", name), "utf8"),
    })),
  );
  let links: BundleLink[] = [];
  try {
    links = (JSON.parse(await readFile(join(dir, "links.json"), "utf8")) as { links: BundleLink[] })
      .links;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { clientId: instance.clientId, placeholders: instance.placeholders, documents, links };
}
