import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { findLeaks } from "./platform-faq-leak.js";

/**
 * FAQ plan part 2 (roadmap 9): a fictional client bundle, so the FAQ
 * pipeline is built and tested on a corpus the hub may hold. The bundle must
 * have the shape the setup check will rely on, name only fictional things,
 * and carry no money figure: figures come from tools (the FSCS limit with
 * its date) or the instance file, never from FAQ text (plan, safety floor).
 */
const BUNDLE = new URL("../../../clients/tidewell/", import.meta.url);

async function loadBundle() {
  const instance = JSON.parse(await readFile(new URL("instance.json", BUNDLE), "utf8")) as {
    clientId: string;
    placeholders: Record<string, string>;
    segments: string[];
  };
  const names = (await readdir(new URL("corpus/", BUNDLE))).filter((n) => n.endsWith(".md"));
  const files = await Promise.all(
    names.map(async (name) => ({
      name,
      text: await readFile(new URL(`corpus/${name}`, BUNDLE), "utf8"),
    })),
  );
  return { instance, files };
}

test("the bundle has an instance and corpus documents with front matter, a title and a description", async () => {
  const { instance, files } = await loadBundle();
  assert.equal(instance.clientId, "tidewell");
  assert.ok(files.length >= 2);
  for (const { name, text } of files) {
    const segment = /^---\nsegment: (\w+)\n/m.exec(text)?.[1];
    assert.ok(segment && instance.segments.includes(segment), `${name}: a known segment`);
    assert.match(text, /^asOf: \d{4}-\d{2}-\d{2}$/m, `${name}: an as-of date`);
    assert.match(text, /^# .+\n\n[^#\n].+/m, `${name}: a title and a description paragraph`);
  }
});

test("twenty question-and-answer units, every one with an answer", async () => {
  const { files } = await loadBundle();
  let units = 0;
  for (const { name, text } of files) {
    const blocks = text.split(/^### /m).slice(1);
    for (const block of blocks) {
      const [question, ...answer] = block.split("\n");
      assert.ok(answer.join("\n").trim().length > 0, `${name}: "${question}" has no answer`);
    }
    units += blocks.length;
  }
  assert.equal(units, 20);
});

test("every placeholder is defined by the instance", async () => {
  const { instance, files } = await loadBundle();
  for (const { name, text } of files) {
    for (const [, key] of text.matchAll(/\{\{(\w+)\}\}/g)) {
      assert.ok(String(key) in instance.placeholders, `${name}: {{${key}}} is not defined`);
    }
  }
});

test("the corpus names nothing real and holds no money figure", async () => {
  const { files } = await loadBundle();
  for (const { name, text } of files) {
    assert.deepEqual(findLeaks(text, name), [], name);
    assert.doesNotMatch(
      text,
      /£\s?\d/,
      `${name}: figures come from tools or the instance, not FAQ text`,
    );
  }
});
