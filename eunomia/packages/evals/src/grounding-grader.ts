/**
 * The grounding grader lives in the API (apps/api/src/verify/grounding.ts),
 * because the live verifier runs the same check before a reply is served:
 * one contract for both places a reply is judged (plan, M3 step 5).
 */
export * from "@eunomia/api/verify/grounding.js";
