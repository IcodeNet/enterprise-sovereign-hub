# 0002 A response cache for answers that do not depend on the customer

Status: proposed (roadmap 11b, 2026-11-04). The owner's ask: questions whose
answer does not change with the customer or over a short time (the FAQ,
"what is this agent", facts about a platform or partner bank) could be served
from a cache, quickly and without a model call.

## Which answers qualify (checked in the code, 2026-11-04)

| Intent | Reads the customer's data? | Cacheable? |
|---|---|---|
| about ("who are you") | No: the assistant profile (`aboutReply`) | Yes |
| faq | No: approved passages (`searchFaq`) | Yes, keyed by the matched passages |
| products (list) | No: the catalogue (`getAvailableProducts`) | Yes, short expiry: rates change |
| products (compare, holdings) | Yes: the customer's own accounts | **Never** |
| balance, coverage, charts | Yes | **Never** |
| portfolio, simulation | Yes, behind consent and approval | **Never** |

Two rules follow, as code, not configuration: nothing built from the
customer's own data is ever cached, and nothing is shared across tenants
(each client is its own instance, roadmap 15).

## What a cache entry is keyed by

Everything that could change the answer: the tenant; the intent; the
normalised question (lower case, collapsed spaces, end punctuation removed,
the same normalisation the pills use); the data version (`MOCK_DATA_VERSION`,
from the evidence shape); the compose and classifier prompt fingerprints; the
model (online answers only). A change to any of them misses the cache, so a
new data set or a reworded prompt can never serve an old answer.

## Exact match first; similar questions later, with care

Exact match on the normalised question is safe and explainable. Matching
similar questions by meaning (embeddings) raises the hit rate but has a
false-hit risk: "what is the notice period?" and "what is the notice
period for the fixed saver?" are close in meaning and differ in answer.
Proposal: exact match now; meaning-based match only after an eval shows a
false-hit rate of zero on the FAQ set, with a high similarity bar.

## Expiry and invalidation

- The FAQ and the about answer: until the data version or a prompt changes
  (both are in the key), with a ceiling of 24 hours.
- The product list: 15 minutes, as rates can change during the day.
- Online (model-worded) answers: the grounding check still runs on a cached
  reply's evidence; a reply that would fail it today is never served.

## Where it lives

In-process memory first (one replica in the cloud demo, `maxReplicas: 1`):
no new service, no cost. A shared cache (Redis, or the Table Storage of
decision 0001) only when there are several replicas.

## Audit

A cached answer is traced like any other turn, plus a `cache: hit` marker
and the key it was served under, so an audit can tell it was not built fresh
and see which data and prompt versions produced it.

## Evidence to gather before building

The share of real turns that are cacheable (from Langfuse: intents about,
faq and products list), and the latency and model cost saved. If that share
is small, the cache is not worth its risk yet.
