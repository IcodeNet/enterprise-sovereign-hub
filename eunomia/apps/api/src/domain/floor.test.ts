import assert from "node:assert/strict";
import test from "node:test";
import { handoffReply } from "../care/handoff.js";
import { checkOutput } from "../guardrails/guardrails.js";
import { adviceDeclineReply } from "../routes/chat-support.js";
import { domainFloor, domainPack, installationFloor, type DomainPack } from "./domain-pack.js";

test("each domain writes its own advice decline; savings keeps its words unchanged", () => {
  const savings = domainFloor(domainPack("savings"));
  assert.equal(
    savings.adviceDecline,
    "I can't tell you which option is best for you, because I don't know your full circumstances. For personal advice, including on tax, please speak to a regulated financial adviser. I can still give you the facts: how the products differ, what you hold, and how your money is protected.",
  );
  const councils = domainFloor(domainPack("councils"));
  assert.match(councils.adviceDecline, /speak to someone at the council/);
  assert.doesNotMatch(councils.adviceDecline, /financial adviser|products/);
});

test("the advice decline follows the installation: a council never points to a financial adviser", () => {
  assert.match(adviceDeclineReply({ EUNOMIA_INSTALLATION: "eunomia" }), /financial adviser/);
  assert.match(adviceDeclineReply({ EUNOMIA_INSTALLATION: "brookfield" }), /at the council/);
});

test("a pack without its crisis signpost does not load, and the error names what is missing", () => {
  const pack = {
    domain: "elsewhere",
    floor: { adviceDecline: "Please ask a professional." },
  } as unknown as DomainPack;
  assert.throws(
    () => domainFloor(pack),
    /domains\/elsewhere\/pack\.json: floor\.crisisSignpost must be set/,
  );
  assert.throws(
    () => domainFloor({ domain: "bare" } as unknown as DomainPack),
    /floor\.adviceDecline and floor\.crisisSignpost must be set/,
  );
  assert.throws(
    () =>
      domainFloor({
        domain: "blank",
        floor: { adviceDecline: "x", crisisSignpost: "  " },
      } as unknown as DomainPack),
    /floor\.crisisSignpost/,
  );
});

test("the urgent reply gives the domain's own crisis lines; the others offer the domain's own topics", () => {
  const council = {
    askAbout: "council tax, bins and recycling, or planning",
    crisisSignpost: installationFloor({ EUNOMIA_INSTALLATION: "brookfield" }).crisisSignpost,
  };
  assert.match(handoffReply("urgent_risk", "AB12CD34", council), /Samaritans .* 116 123.*999/);
  for (const kind of ["vulnerability", "complaint"] as const) {
    const reply = handoffReply(kind, "AB12CD34", council);
    assert.match(
      reply,
      /You can still ask me about council tax, bins and recycling, or planning\.$/,
    );
    assert.doesNotMatch(reply, /balance|cover|products/);
    assert.equal(checkOutput(reply, []).allowed, true, checkOutput(reply, []).reason);
  }
  const elsewhere = handoffReply("urgent_risk", "AB12CD34", {
    askAbout: "x",
    crisisSignpost: "Call the local line on 000.",
  });
  assert.match(
    elsewhere,
    /^I'm really sorry you're feeling like this\. Call the local line on 000\. I've also asked/,
  );
});
