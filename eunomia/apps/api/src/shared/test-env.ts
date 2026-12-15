/**
 * Runs a test body with some environment settings removed, then puts them
 * back exactly as they were. For tests that describe what the server does
 * when a setting is absent: without this they would fail on any machine where
 * the setting is present, for example EUNOMIA_DATABASE_URL while the
 * PostgreSQL tests run. With Node's default test settings (used here: no
 * --test-isolation=none, no concurrency option in any test file) each test
 * file runs in its own process and its tests one after another, so no other
 * test sees the change.
 */
export async function withoutEnv<T>(names: string[], run: () => Promise<T>): Promise<T> {
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try {
    return await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}
