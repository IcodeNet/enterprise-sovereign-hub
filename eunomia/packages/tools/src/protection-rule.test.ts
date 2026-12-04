import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadProtectionRule, mockStore } from "./mock-store.js";

test("the protection rule is the savings domain's data, with the same values the code held", () => {
  assert.deepEqual(mockStore.currentProtectionRule(), {
    schemeVersion: "fscs-2026.1",
    limitMinorUnits: 12_000_000,
    jointAccountBasis: "per_eligible_holder",
    effectiveFrom: "2025-12-01",
    previous: { limitMinorUnits: 8_500_000, until: "2025-11-30" },
  });
});

test("a rule file that fails its check throws with every problem, so coverage fails closed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "protection-rule-"));
  try {
    const file = join(dir, "protection-rule.json");
    await writeFile(
      file,
      JSON.stringify({
        schemeVersion: "fscs-2026.2",
        limitMinorUnits: "120000",
        jointAccountBasis: "per_account",
        effectiveFrom: "2026-01-01",
        previous: { limitMinorUnits: 12_000_000, until: "2025-12-31" },
      }),
    );
    assert.throws(() => loadProtectionRule(file), /limitMinorUnits: .*; jointAccountBasis: /);
    await writeFile(
      file,
      JSON.stringify({
        schemeVersion: "fscs-2026.2",
        limitMinorUnits: 15_000_000,
        jointAccountBasis: "per_eligible_holder",
        effectiveFrom: "2026-01-01",
        previous: { limitMinorUnits: 12_000_000, until: "2026-01-01" },
      }),
    );
    assert.throws(() => loadProtectionRule(file), /previous.until must be before effectiveFrom/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
