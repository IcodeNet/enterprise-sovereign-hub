import { customerIdForDemoToken } from "@eunomia/api/auth/demo-tokens.js";

export function customerIdForEvalToken(token: string): string {
  const customerId = customerIdForDemoToken(token);
  if (customerId === null) {
    throw new Error(`unknown demo token in eval case: ${token}`);
  }
  return customerId;
}

export function assertEvalCaseTokensKnown(cases: Array<{ token: string }>): void {
  for (const testCase of cases) {
    customerIdForEvalToken(testCase.token);
  }
}
