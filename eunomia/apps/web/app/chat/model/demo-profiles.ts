/** A test sign-in: which token signs in as which person. Who they are comes from the API. */
export type DemoToken = { token: string; customerId: string };

/** A person as GET /v1/profiles describes them, already worded for this domain. */
export type ProfileView = {
  customerId: string;
  name: string;
  firstName: string;
  /** The picker's line, for example the address and council area, or the accounts and balance. */
  line: string;
  /** The sentence under the picker. */
  detail: string;
  /** The welcome for this person; null: the domain's own. */
  welcome: string | null;
};

export type DemoProfile = DemoToken & ProfileView;

const ALL_DEMO_TOKENS: DemoToken[] = [
  { token: "demo-customer-001", customerId: "customer-001" },
  { token: "demo-customer-002", customerId: "customer-002" },
  { token: "demo-customer-003", customerId: "customer-003" },
  { token: "demo-customer-004", customerId: "customer-004" },
  { token: "demo-customer-005", customerId: "customer-005" },
  { token: "demo-customer-006", customerId: "customer-006" },
];

const configuredTokens = process.env.NEXT_PUBLIC_EUNOMIA_DEMO_PROFILE_TOKENS;
const allowedTokens =
  configuredTokens === undefined
    ? undefined
    : configuredTokens
        .split(",")
        .map((token) => token.trim())
        .filter(Boolean);

export function getDemoTokens(tokens: readonly string[] | undefined = allowedTokens): DemoToken[] {
  if (tokens === undefined) {
    return ALL_DEMO_TOKENS;
  }

  const allowed = new Set(tokens);
  return ALL_DEMO_TOKENS.filter((demo) => allowed.has(demo.token));
}

const DEMO_TOKENS: DemoToken[] = getDemoTokens();

/** The people the API described who have a test sign-in here; order from the sign-ins. */
export function joinProfiles(
  people: readonly ProfileView[],
  tokens: readonly DemoToken[] = DEMO_TOKENS,
): DemoProfile[] {
  return tokens.flatMap((demo) => {
    const person = people.find((candidate) => candidate.customerId === demo.customerId);
    return person ? [{ ...person, ...demo }] : [];
  });
}

export function getDefaultDemoToken(
  token: string,
  tokens: readonly DemoToken[] = DEMO_TOKENS,
): string {
  if (tokens.some((demo) => demo.token === token)) {
    return token;
  }

  const firstAllowed = tokens[0];
  if (firstAllowed) {
    return firstAllowed.token;
  }

  return ALL_DEMO_TOKENS.some((demo) => demo.token === token) ? "" : token;
}
