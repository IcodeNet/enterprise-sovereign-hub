import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadBundle } from "./load-bundle.js";
import { checkBundle } from "./setup-check.js";

test("the Tidewell folder loads into an input the setup check passes", async () => {
  const bundle = await loadBundle(
    fileURLToPath(new URL("../../../clients/tidewell/", import.meta.url)),
  );
  assert.equal(bundle.clientId, "tidewell");
  assert.deepEqual(
    bundle.documents.map((d) => d.id),
    ["business-savings", "personal-savings"],
  );
  assert.equal(bundle.links?.length, 2);
  assert.equal(checkBundle(bundle).passed, true);
});
