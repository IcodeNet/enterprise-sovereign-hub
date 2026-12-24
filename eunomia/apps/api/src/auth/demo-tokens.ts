export interface DemoTokenIdentity {
  customerId: string;
  role: "customer" | "reviewer";
}

export type DemoTokenMap = Record<string, DemoTokenIdentity>;

export const DEMO_AUTH_TOKEN_MAP: DemoTokenMap = Object.freeze({
  "demo-customer-001": { customerId: "customer-001", role: "customer" },
  "demo-customer-002": { customerId: "customer-002", role: "customer" },
  "demo-customer-003": { customerId: "customer-003", role: "customer" },
  "demo-customer-004": { customerId: "customer-004", role: "customer" },
  "demo-customer-005": { customerId: "customer-005", role: "customer" },
  "demo-customer-006": { customerId: "customer-006", role: "customer" },
  "demo-reviewer-001": { customerId: "reviewer-001", role: "reviewer" },
});

export const DEMO_AUTH_TOKENS_JSON = JSON.stringify(DEMO_AUTH_TOKEN_MAP);

export const DEFAULT_DEMO_BEARER_TOKEN = "demo-customer-001";

export function customerIdForDemoToken(token: string): string | null {
  return Object.hasOwn(DEMO_AUTH_TOKEN_MAP, token) ? DEMO_AUTH_TOKEN_MAP[token].customerId : null;
}
