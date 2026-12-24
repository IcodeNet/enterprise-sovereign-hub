/**
 * The reviewer queue's view (E09, doc 23, section 3, item 5), rendered to
 * HTML as React would show it: both lists with labelled sections, every
 * field with its label, the empty states, and decision buttons only where
 * the panel gives it a way to decide.
 *
 * The component imports a CSS module, which Node cannot load, so a `.css`
 * handler is added to Node's module loader first, as in PartnersPanel.test.ts.
 */
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { approvalRows, challengeRows, type ReviewQueueView } from "../model/review-queue";

type Loader = (module: { exports: unknown }, filename: string) => void;
const extensions = (Module as unknown as { _extensions: Record<string, Loader> })._extensions;
extensions[".css"] = (module) => {
  module.exports = new Proxy(
    {},
    { get: (_target, key) => (key === "__esModule" ? undefined : String(key)) },
  );
};
(globalThis as { React?: typeof React }).React = React;

const SAMPLE: ReviewQueueView = {
  approvals: {
    items: [
      {
        approvalId: "11111111-1111-4111-8111-111111111111",
        reference: "11111111",
        customerId: "customer-001",
        actionType: "portfolio_spread",
        createdAt: "2026-12-23T10:00:00.000Z",
        expiresAt: "2026-12-23T11:00:00.000Z",
        requestText: "Spread my savings",
        consentRecorded: true,
      },
    ],
    more: false,
  },
  challenges: {
    items: [
      {
        challengeId: "55555555-5555-4555-8555-555555555555",
        reference: "55555555",
        customerId: "customer-002",
        traceId: "0f6b1c2d-0000-4000-8000-000000000001",
        reason: "incorrect-data",
        requestedAction: "correct",
        status: "in_review",
        details: "The balance is wrong",
        createdAt: "2026-12-23T09:00:00.000Z",
        updatedAt: "2026-12-23T09:30:00.000Z",
      },
    ],
    more: false,
  },
};

async function render(view: ReviewQueueView, withActions: boolean): Promise<string> {
  const { ReviewQueueList } = await import("./ReviewQueuePanel");
  return renderToStaticMarkup(
    createElement(ReviewQueueList, {
      view,
      ...(withActions ? { actions: { onAsk: () => undefined } } : {}),
    }),
  );
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("'", "&#x27;");

test("both lists are labelled sections, with every field and its label", async () => {
  const html = await render(SAMPLE, true);
  assert.match(html, /<h4 id="review-queue-approvals"[^>]*>Approvals waiting for a decision<\/h4>/);
  assert.match(html, /<h4 id="review-queue-challenges"[^>]*>Open challenges<\/h4>/);
  for (const row of [
    ...approvalRows(SAMPLE.approvals.items[0]!),
    ...challengeRows(SAMPLE.challenges.items[0]!),
  ]) {
    assert.ok(html.includes(`<dt>${escape(row.label)}</dt>`), row.label);
    assert.ok(html.includes(`<dd>${escape(row.value)}</dd>`), row.id);
  }
});

test("decision buttons: approve and reject, and only the status moves left", async () => {
  const html = await render(SAMPLE, true);
  assert.ok(html.includes(">Approve</button>"));
  assert.ok(html.includes(">Reject</button>"));
  // In review already: only "Close" is offered.
  assert.ok(html.includes(">Close</button>"));
  assert.equal(html.includes(">Mark as in review</button>"), false);
  // Without a way to decide (a plain view), no button is drawn.
  assert.equal((await render(SAMPLE, false)).includes("<button"), false);
});

test("a click only asks: the confirmation names the request and replaces its buttons", async () => {
  const { ReviewQueueList } = await import("./ReviewQueuePanel");
  const item = SAMPLE.approvals.items[0]!;
  const html = renderToStaticMarkup(
    createElement(ReviewQueueList, {
      view: SAMPLE,
      actions: {
        onAsk: () => undefined,
        asking: {
          kind: "approval",
          id: item.approvalId,
          reference: item.reference,
          customerId: item.customerId,
          decision: "approved",
        },
      },
    }),
  );
  assert.ok(html.includes('data-testid="review-queue-confirm"'));
  assert.ok(html.includes("Approve request reference 11111111 for customer customer-001?"));
  assert.ok(html.includes(">Yes, send it</button>"));
  assert.equal(html.includes(">Approve</button>"), false);
  // The challenge, not being asked about, keeps its own button.
  assert.ok(html.includes(">Close</button>"));
});

test("an empty queue says so in both lists", async () => {
  const html = await render(
    { approvals: { items: [], more: false }, challenges: { items: [], more: false } },
    true,
  );
  assert.ok(html.includes("No approval waits for a decision."));
  assert.ok(html.includes("No challenge is open."));
  assert.equal(html.includes("<button"), false);
});
