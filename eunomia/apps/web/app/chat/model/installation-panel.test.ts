import assert from "node:assert/strict";
import test from "node:test";
import {
  brandingFromLabel,
  databaseLine,
  faqLine,
  modelsLine,
  probeLine,
  logoLine,
  recordToolLine,
  recordsLine,
  writeLine,
  profilesLine,
  themeLine,
  toolLine,
  type InstallationPanelView,
} from "./installation-panel";

const corpus = {
  folder: "clients/brookfield/corpus",
  passed: true,
  errors: [],
  warnings: [],
  documents: 1,
  units: 9,
  segment: "resident",
};

const view: InstallationPanelView = {
  installation: "brookfield",
  domain: "councils",
  folders: { platform: "clients/brookfield", domain: "domains/councils" },
  features: { goals: false, suggestions: "starters" },
  intents: ["about", "faq", "unknown"],
  fallbackIntent: "faq",
  faq: { source: "corpus", corpus },
  tools: [
    {
      name: "searchFaq",
      action: "read_internal_faq_knowledge",
      intents: ["faq"],
      data: "the installation's own corpus (clients/brookfield/corpus)",
    },
  ],
  toolsNotInDomain: ["getAccountDetails"],
  models: [],
  services: {
    database: { kind: "files", where: "apps/api/data (JSON files)" },
    langfuse: { configured: false, host: null },
    probes: {},
  },
  theme: { file: "clients/brookfield/theme.json", passed: true, errors: [], changed: 9 },
  logo: { file: "clients/brookfield/logo.json", passed: true, errors: [], shapes: 5 },
  profiles: {
    file: "clients/brookfield/residents.json",
    passed: true,
    errors: [],
    label: "Resident profile",
    people: 6,
  },
  branding: [],
};

test("the FAQ line says which corpus answers and whether it passes its setup check", () => {
  assert.equal(
    faqLine(view),
    "Its own corpus, clients/brookfield/corpus: 1 document, 9 units for resident customers; passes its setup check.",
  );
  const failing = {
    ...corpus,
    passed: false,
    errors: ["faq: placeholder {{phone}} is not defined"],
  };
  assert.match(
    faqLine({ ...view, faq: { source: "corpus", corpus: failing } }),
    /fails its setup check: faq: placeholder \{\{phone\}\} is not defined/,
  );
  assert.equal(
    faqLine({ ...view, faq: { source: "builtin", corpus: null } }),
    "The three built-in passages (no corpus of its own).",
  );
  assert.match(
    faqLine({ ...view, faq: { source: "builtin", corpus } }),
    /^The three built-in passages \(no corpus of its own\)\. The developer switch reads clients\/brookfield/,
  );
});

test("tools, models, the database and probes read as sentences", () => {
  assert.equal(
    toolLine(view.tools[0]!),
    "searchFaq (faq): the installation's own corpus (clients/brookfield/corpus)",
  );
  assert.equal(modelsLine([]), "No live model has credentials: every reply is the offline one.");
  assert.equal(
    modelsLine([
      { id: "gpt-6-mini", provider: "openai" },
      { id: "gpt-6", provider: "openai" },
      { id: "ollama:qwen3.5", provider: "ollama" },
    ]),
    "openai: 2 models; ollama: 1 model",
  );
  assert.equal(
    databaseLine({ kind: "postgres", where: "postgres://eunomia@127.0.0.1:5433/eunomia" }),
    "Postgres at postgres://eunomia@127.0.0.1:5433/eunomia",
  );
  assert.match(databaseLine(view.services.database), /nothing survives a new container/);
  assert.equal(probeLine("ollama", { status: "ok" }), "ollama: ok");
  assert.equal(
    probeLine("langfuse", { status: "degraded", detail: "timeout" }),
    "langfuse: degraded (timeout)",
  );
});

test("each branding value names the file to change it in", () => {
  assert.equal(brandingFromLabel("platform", view), "platform (clients/brookfield/instance.json)");
  assert.equal(brandingFromLabel("domain", view), "domain default (domains/councils/pack.json)");
  assert.equal(brandingFromLabel("deployment", view), "deployment setting (environment)");
});

test("the theme line says whose look it is, or that a file was refused", () => {
  assert.equal(
    themeLine(view.theme),
    "clients/brookfield/theme.json: 9 tokens over the base theme; contrast and values checked.",
  );
  assert.equal(
    themeLine({ file: null, passed: true, errors: [], changed: 0 }),
    "The base theme (no theme file of its own).",
  );
  assert.match(
    themeLine({ ...view.theme, passed: false, errors: ["x"], changed: 0 }),
    /fails its check, so the base theme is shown/,
  );
});

test("the logo line says whose mark it is, or that a file was refused", () => {
  assert.equal(
    logoLine(view.logo),
    "clients/brookfield/logo.json: 5 shapes in the theme's logo colours; checked.",
  );
  assert.equal(
    logoLine({ file: null, passed: true, errors: [], shapes: 0 }),
    "The built-in mark (no logo of its own).",
  );
  assert.match(
    logoLine({ ...view.logo, passed: false, errors: ["x"], shapes: 0 }),
    /fails its check, so the built-in mark is shown/,
  );
});

test("the profiles line says which file the test people come from, or that it was refused", () => {
  assert.equal(
    profilesLine(view.profiles),
    "clients/brookfield/residents.json: 6 people; checked.",
  );
  assert.match(
    profilesLine({ ...view.profiles, passed: false, people: 0 }),
    /fails its check, so nobody is shown/,
  );
  assert.equal(
    profilesLine({ file: null, passed: true, errors: [], label: "Profile", people: 0 }),
    "No test profiles for this installation.",
  );
});

test("the FAQ line says so when an installation has nothing to answer from", () => {
  assert.match(faqLine({ ...view, faq: { source: "none", corpus: null } }), /^None: /);
});

test("the record tools line says where each reads from, or that it is not connected", () => {
  assert.equal(
    recordToolLine({ name: "getCouncilTaxBalance", source: "Council tax records", host: null }),
    "getCouncilTaxBalance (Council tax records): not connected, so its questions go to the FAQ",
  );
  assert.match(
    recordToolLine({
      name: "getCouncilTaxBalance",
      source: "Council tax records",
      host: "records.example",
    }),
    /at records\.example, signed requests/,
  );
  const base = { passed: true, errors: [], secretName: "K", localHosts: [], tools: [] };
  assert.match(recordsLine({ ...base, file: null }), /No tools\.json/);
  assert.match(
    recordsLine({ ...base, file: "clients/x/tools.json", passed: false }),
    /fails its check/,
  );
  assert.match(
    recordsLine({ ...base, file: "clients/x/tools.json" }),
    /signed with K \(its value is never shown\)/,
  );
});

test("a write says where it goes once confirmed, and whether the platform can undo it", () => {
  assert.equal(
    writeLine({ name: "giveNotice", title: "Give notice", host: null, undoable: false }),
    "giveNotice (Give notice): not connected, so no card is offered",
  );
  assert.match(
    writeLine({ name: "giveNotice", title: "Give notice", host: "p.example", undoable: false }),
    /at p\.example, sent only when the customer confirms on the card; the platform cannot undo it/,
  );
  assert.doesNotMatch(
    writeLine({ name: "giveNotice", title: "Give notice", host: "p.example", undoable: true }),
    /cannot undo/,
  );
});
