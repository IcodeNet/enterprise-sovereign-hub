/**
 * React keys for the rows of a tool's answer card (components/ToolResultCard.tsx).
 * Labels repeat on purpose: "What can you do?" gives one "Can" row per thing
 * the assistant can do and one "Won't" row per thing it will not, and a
 * holdings table or a list of accounts can have two rows with the same label.
 * React needs a key that is unique among the rows, so the row's position is
 * part of it (PR #206; tests in row-keys.test.ts and
 * components/ToolResultCard.test.ts).
 */
export function rowKey(rowIndex: number, label: string): string {
  return `${rowIndex}-${label}`;
}
