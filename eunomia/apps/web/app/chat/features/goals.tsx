"use client";

/**
 * The savings goal screens behind the core's goal hook (`../model/goals-feature.ts`).
 * The chat page loads this file by name, and only when the installation's
 * `features.goals` is on, so a council never fetches it (E01 PR 6, slice 2).
 */
import { useEffect } from "react";
import { GoalCard, type GoalRequest } from "../components/GoalCard";
import { GoalSuggestionRow } from "../components/GoalSuggestionRow";
import { useGoal } from "../hooks/useGoal";
import { goalSummary, type GoalRecord } from "../model/goal";
import type { GoalCardProps, GoalsFeature } from "../model/goals-feature";

/** The card with its goal state; the page remounts it for each customer. */
function SavingsGoalCard({ token, request, today, onGoalChange }: GoalCardProps) {
  const state = useGoal(token);
  const key = `${state.goal?.goalId ?? "none"}:${state.goal?.version ?? 0}`;
  useEffect(() => onGoalChange(key), [key, onGoalChange]);
  // The purpose is the API's own word for a savings goal, as it was before the hook.
  return <GoalCard state={state} request={request as GoalRequest | null} today={today} />;
}

export const feature: GoalsFeature = {
  Card: SavingsGoalCard,
  SuggestionRow: GoalSuggestionRow,
  // The customer record holds the full savings goal the API stored.
  summary: (goal) => goalSummary(goal as GoalRecord),
};
