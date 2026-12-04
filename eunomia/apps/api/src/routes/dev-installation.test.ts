import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import {
  databaseWhere,
  registerDevInstallationRoutes,
  type DevInstallationDeps,
  type InstallationPanelView,
} from "./dev-installation.js";

const probes = async () => ({ langfuse: { status: "not configured" as const } });

async function panelFor(env: NodeJS.ProcessEnv, extra: Partial<DevInstallationDeps> = {}) {
  const app = Fastify();
  registerDevInstallationRoutes(app, true, { probes, databaseUrl: null, env, ...extra });
  await app.ready();
  const response = await app.inject({
    method: "GET",
    url: "/v1/dev/installation",
    headers: { authorization: "Bearer demo-customer-001" },
  });
  assert.equal(response.statusCode, 200);
  return { body: response.body, view: response.json() as InstallationPanelView };
}

const from = (view: InstallationPanelView, key: string) =>
  view.branding.find((row) => row.key === key);

test("a council installation: its own folder, its corpus checked, only the FAQ tool, its branding over the domain's", async () => {
  const { view } = await panelFor({ EUNOMIA_INSTALLATION: "brookfield" });
  assert.equal(view.installation, "brookfield");
  assert.equal(view.domain, "councils");
  assert.deepEqual(view.folders, { platform: "clients/brookfield", domain: "domains/councils" });
  assert.equal(view.features.goals, false);
  assert.equal(view.faq.source, "corpus");
  assert.equal(view.faq.corpus?.folder, "clients/brookfield/corpus");
  assert.equal(view.faq.corpus?.passed, true);
  assert.equal(view.faq.corpus?.segment, "resident");
  assert.ok((view.faq.corpus?.units ?? 0) > 0);
  assert.deepEqual(
    view.tools.map((tool) => tool.name),
    ["searchFaq"],
  );
  assert.match(view.tools[0]!.data, /clients\/brookfield\/corpus/);
  assert.ok(view.toolsNotInDomain.includes("getAccountDetails"));
  assert.deepEqual(from(view, "platformName"), {
    key: "platformName",
    value: "Brookfield District Council",
    from: "platform",
  });
  assert.equal(from(view, "eyebrow")?.from, "domain");
  assert.equal(from(view, "eyebrow")?.value, "Residents' assistant");
  assert.deepEqual(view.theme, {
    file: "clients/brookfield/theme.json",
    passed: true,
    errors: [],
    changed: 9,
  });
  assert.deepEqual(view.logo, {
    file: "clients/brookfield/logo.json",
    passed: true,
    errors: [],
    shapes: 5,
  });
  // Fix 8: the council's language, currency and time zone, each from its domain.
  assert.deepEqual(view.locale, {
    values: [
      { key: "language", value: "en-GB", from: "domain" },
      { key: "currency", value: "GBP", from: "domain" },
      { key: "timeZone", value: "Europe/London", from: "domain" },
    ],
    errors: [],
  });
});

test("Eunomia: savings tools on fictional data, the built-in FAQ, the switch's corpus still checked", async () => {
  const { view } = await panelFor({ EUNOMIA_INSTALLATION: "eunomia" });
  assert.equal(view.domain, "savings");
  assert.equal(view.folders.platform, "clients/eunomia");
  assert.equal(view.faq.source, "builtin");
  assert.equal(view.faq.corpus?.folder, "clients/tidewell/corpus");
  assert.ok(view.tools.some((tool) => tool.name === "getFscsCoverage"));
  assert.equal(
    view.tools.find((tool) => tool.name === "getFscsCoverage")!.data,
    "fictional savings data (domains/savings/sample-data/accounts.json, domains/savings/sample-data/products.json)",
  );
  assert.match(view.tools.find((tool) => tool.name === "searchFaq")!.data, /built-in passages/);
  assert.deepEqual(view.toolsNotInDomain, []);
  assert.equal(from(view, "assistantName")?.from, "platform");
  assert.deepEqual(view.theme, { file: null, passed: true, errors: [], changed: 0 });
  assert.deepEqual(view.logo, { file: null, passed: true, errors: [], shapes: 0 });
});

test("a deployment setting is shown as such, and no secret ever leaves the server", async () => {
  const { view, body } = await panelFor(
    {
      EUNOMIA_INSTALLATION: "eunomia",
      EUNOMIA_PLATFORM_NAME: "Harborview Savings",
      OPENAI_API_KEY: "sk-test-secret-123",
      LANGFUSE_HOST: "http://localhost:3001",
      LANGFUSE_PUBLIC_KEY: "pk-lf-public",
      LANGFUSE_SECRET_KEY: "sk-lf-secret-456",
    },
    { databaseUrl: "postgres://eunomia:hunter2@127.0.0.1:5433/eunomia" },
  );
  assert.deepEqual(from(view, "platformName"), {
    key: "platformName",
    value: "Harborview Savings",
    from: "deployment",
  });
  assert.ok(view.models.some((model) => model.provider === "openai"));
  assert.deepEqual(view.services.langfuse, { configured: true, host: "http://localhost:3001" });
  assert.equal(view.services.database.kind, "postgres");
  for (const secret of ["sk-test-secret-123", "sk-lf-secret-456", "hunter2"]) {
    assert.ok(!body.includes(secret), `the panel leaked ${secret}`);
  }
});

test("a database address is shown without its password", () => {
  assert.equal(
    databaseWhere("postgres://eunomia:hunter2@127.0.0.1:5433/eunomia"),
    "postgres://eunomia@127.0.0.1:5433/eunomia",
  );
  assert.equal(databaseWhere("not a url"), "set (not a URL)");
});

test("off wherever developer tools are off, and only for a signed-in caller", async () => {
  const off = Fastify();
  registerDevInstallationRoutes(off, false, { probes, databaseUrl: null });
  await off.ready();
  const hidden = await off.inject({
    method: "GET",
    url: "/v1/dev/installation",
    headers: { authorization: "Bearer demo-customer-001" },
  });
  assert.equal(hidden.statusCode, 404);

  const on = Fastify();
  registerDevInstallationRoutes(on, true, { probes, databaseUrl: null });
  await on.ready();
  assert.equal((await on.inject({ method: "GET", url: "/v1/dev/installation" })).statusCode, 401);
});

test("a council's tools.json without its secret set: nothing connected, and the panel says why", async () => {
  const { view } = await panelFor({ EUNOMIA_INSTALLATION: "brookfield" });
  assert.deepEqual(view.records, {
    file: "clients/brookfield/tools.json",
    passed: false,
    errors: ["BROOKFIELD_TOOLS_SIGNING_KEY is not set, or shorter than 32 characters"],
    secretName: "BROOKFIELD_TOOLS_SIGNING_KEY",
    localHosts: [],
    tools: [
      { name: "getCouncilTaxBalance", source: "Council tax records", host: null },
      { name: "getBinDay", source: "Waste collection rounds", host: null },
    ],
    writes: [
      { name: "reportMissedBin", title: "Report a missed bin", host: null, undoable: false },
    ],
  });
});

test("with its secret set: the tool is connected to its host, and the secret's value is never served", async () => {
  const { body, view } = await panelFor({
    EUNOMIA_INSTALLATION: "brookfield",
    BROOKFIELD_TOOLS_SIGNING_KEY: "q".repeat(40),
    EUNOMIA_TOOLS_LOCAL_HOSTS: "records.brookfield.example=127.0.0.1:8790",
  });
  assert.equal(view.records.passed, true);
  assert.deepEqual(view.records.localHosts, ["records.brookfield.example"]);
  assert.deepEqual(
    view.records.tools.map((tool) => tool.host),
    ["records.brookfield.example", "records.brookfield.example"],
  );
  assert.deepEqual(view.records.writes, [
    {
      name: "reportMissedBin",
      title: "Report a missed bin",
      host: "records.brookfield.example",
      undoable: false,
    },
  ]);
  assert.doesNotMatch(body, /qqqq/);
});

test("a savings installation has no record tools; its write shows unconnected until bound", async () => {
  const { view } = await panelFor({ EUNOMIA_INSTALLATION: "eunomia" });
  assert.deepEqual(view.records.tools, []);
  assert.deepEqual(view.records.writes, [
    { name: "giveNotice", title: "Give notice", host: null, undoable: false },
  ]);
});

test("Tidewell with its secret set: notice goes to its system, which cannot undo it", async () => {
  const { view } = await panelFor({
    EUNOMIA_INSTALLATION: "tidewell",
    TIDEWELL_TOOLS_SIGNING_KEY: "t".repeat(40),
    EUNOMIA_TOOLS_LOCAL_HOSTS: "platform.tidewell.example=127.0.0.1:8791",
  });
  assert.deepEqual(view.records.errors, []);
  assert.deepEqual(view.records.writes, [
    {
      name: "giveNotice",
      title: "Give notice",
      host: "platform.tidewell.example",
      undoable: false,
    },
  ]);
});
