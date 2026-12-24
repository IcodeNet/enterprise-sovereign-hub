import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CLIENTS_DIR } from "../shared/installation-paths.js";
import { corpusFaqSearch, defaultFaqSource, faqCorpusClient } from "./corpus-faq.js";

test("the installation's corpus answers 'how do I open an account?' with its own unit, placeholders filled", async () => {
  const search = await corpusFaqSearch("tidewell");
  const results = search("How do I open an account?", 2);
  assert.equal(results[0]?.faqId, "personal-savings/opening-an-account/how-do-i-open-an-account");
  assert.match(results[0]?.excerpt ?? "", /£1,000/);
  assert.doesNotMatch(JSON.stringify(results), /\{\{/);
});

test("a bundle that fails its setup check is never used", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eunomia-corpus-"));
  try {
    await cp(join(CLIENTS_DIR, "tidewell"), join(dir, "broken"), { recursive: true });
    // A placeholder the instance does not define: the setup check refuses the bundle.
    await writeFile(
      join(dir, "broken", "corpus", "extra.md"),
      "# Extra\n\nAbout {{undefinedThing}}.\n\n## Section\n\n### A question?\n\nAn answer about {{undefinedThing}}.\n",
    );
    await assert.rejects(corpusFaqSearch("broken", dir), /failed its setup check/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an installation with its own corpus answers its FAQ from it by default; one without stays on the built-in passages", () => {
  assert.equal(defaultFaqSource({ EUNOMIA_INSTALLATION: "tidewell" }), "corpus");
  assert.equal(faqCorpusClient({ EUNOMIA_INSTALLATION: "tidewell" }), "tidewell");
  assert.equal(defaultFaqSource({ EUNOMIA_INSTALLATION: "eunomia" }), "builtin");
  assert.equal(defaultFaqSource({}), "builtin");
});
