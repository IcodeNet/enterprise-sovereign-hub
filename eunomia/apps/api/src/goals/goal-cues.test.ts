import assert from "node:assert/strict";
import test from "node:test";
import {
  detectGoalCommand,
  detectGoalCue,
  goalCommandReply,
  goalSuggestionSentence,
} from "./goal-cues.js";

const purpose = (text: string) => detectGoalCue(text)?.purpose ?? null;

test("what a customer says they are saving for is recognised", () => {
  assert.equal(purpose("I'm saving for a house, where should my money sit?"), "house_deposit");
  assert.equal(purpose("We're saving up for our first home"), "house_deposit");
  assert.equal(purpose("I want to buy a flat in two years"), "house_deposit");
  assert.equal(purpose("As a first-time buyer, how does a notice account work?"), "house_deposit");
  assert.equal(purpose("I'm building up a rainy day fund"), "emergency_fund");
  assert.equal(purpose("This is my emergency pot"), "emergency_fund");
  assert.equal(purpose("Saving for our wedding next summer"), "big_purchase");
  assert.equal(purpose("putting money aside for a new car"), "big_purchase");
});

test("questions without a goal, someone else's goal, or a denied goal are not cues", () => {
  for (const text of [
    "What is my balance?",
    "Am I covered if a bank fails?",
    "How much interest will I earn on my house?",
    "I'm not saving for a house any more",
    "My daughter is saving for a house",
    "My son's saving for a car",
  ]) {
    assert.equal(detectGoalCue(text), null, text);
  }
});

test("the cue names the words that matched, and the sentence is the owner's wording", () => {
  assert.deepEqual(detectGoalCue("I am Saving  for a HOUSE"), {
    purpose: "house_deposit",
    cue: "saving for a house",
  });
  assert.equal(
    goalSuggestionSentence("house_deposit"),
    "It sounds like you're saving for a home. Shall I note that as your goal?",
  );
});

test("asking to change or remove the goal is recognised; other goal talk is not", () => {
  assert.equal(detectGoalCommand("My goal has changed"), "change");
  assert.equal(detectGoalCommand("Can I update my savings goal?"), "change");
  assert.equal(detectGoalCommand("I want to set a goal"), "change");
  assert.equal(detectGoalCommand("Forget my goal please"), "remove");
  assert.equal(detectGoalCommand("We no longer have a goal"), "remove");
  assert.equal(detectGoalCommand("Delete the goal"), "remove");
  assert.equal(detectGoalCommand("What is my balance?"), null);
  assert.equal(detectGoalCommand("I'm saving for a house"), null);
});

test("a goal command only ever opens the card or asks to confirm", () => {
  assert.match(goalCommandReply("change", true), /press Save/);
  assert.match(goalCommandReply("change", false), /don't have a goal saved yet/);
  assert.match(goalCommandReply("remove", true), /confirm on the goal card/);
  assert.match(goalCommandReply("remove", false), /nothing to remove/);
});
