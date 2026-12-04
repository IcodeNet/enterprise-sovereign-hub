const DEFAULT_AUTH_TOKENS_JSON =
  '{"demo-customer-001":{"customerId":"customer-001","role":"customer"},"demo-customer-002":{"customerId":"customer-002","role":"customer"},"demo-customer-003":{"customerId":"customer-003","role":"customer"},"demo-customer-004":{"customerId":"customer-004","role":"customer"},"demo-customer-005":{"customerId":"customer-005","role":"customer"},"demo-customer-006":{"customerId":"customer-006","role":"customer"},"demo-reviewer-001":{"customerId":"reviewer-001","role":"reviewer"}}';

const DEMO_PROFILE_CUSTOMERS = {
  "demo-customer-001": "customer-001",
  "demo-customer-002": "customer-002",
  "demo-customer-003": "customer-003",
  "demo-customer-004": "customer-004",
  "demo-customer-005": "customer-005",
  "demo-customer-006": "customer-006",
};

export function buildDevEnvironment(sourceEnv) {
  const authTokensJson = sourceEnv.EUNOMIA_AUTH_TOKENS_JSON ?? DEFAULT_AUTH_TOKENS_JSON;
  const authTokens = JSON.parse(authTokensJson);

  if (authTokens === null || typeof authTokens !== "object" || Array.isArray(authTokens)) {
    throw new Error("EUNOMIA_AUTH_TOKENS_JSON must be a JSON object.");
  }

  const availableProfileTokens = Object.entries(DEMO_PROFILE_CUSTOMERS)
    .filter(([token, customerId]) => {
      const identity = authTokens[token];
      return (
        identity !== null &&
        typeof identity === "object" &&
        identity.customerId === customerId &&
        identity.role !== "reviewer"
      );
    })
    .map(([token]) => token);

  return {
    ...sourceEnv,
    EUNOMIA_AUTH_TOKENS_JSON: authTokensJson,
    EUNOMIA_ALLOWED_ORIGINS: sourceEnv.EUNOMIA_ALLOWED_ORIGINS ?? "http://localhost:3000",
    // Local Ollama models in the online-mode picker; set it to "" to hide them.
    EUNOMIA_OLLAMA_BASE_URL: sourceEnv.EUNOMIA_OLLAMA_BASE_URL ?? "http://localhost:11434/v1",
    NEXT_PUBLIC_EUNOMIA_DEMO_PROFILE_TOKENS: availableProfileTokens.join(","),
  };
}

/** The local stack from `pnpm langfuse:up` (langfuse/docker-compose.yml seeds these keys). */
export const LOCAL_LANGFUSE = {
  LANGFUSE_HOST: "http://localhost:3001",
  LANGFUSE_PUBLIC_KEY: "pk-lf-eunomia-local",
  LANGFUSE_SECRET_KEY: "sk-lf-eunomia-local",
};

const OFF_VALUES = ["off", "0", "false", "no"];

/** True when a Langfuse switch variable (EUNOMIA_DEV_LANGFUSE, EUNOMIA_E2E_LANGFUSE) says off. */
export function isSwitchOff(value) {
  return OFF_VALUES.includes((value ?? "").trim().toLowerCase());
}

/**
 * Decides whether `pnpm dev` should start the local Langfuse. A flag on the
 * command line (`pnpm dev -- --no-langfuse` or `--langfuse`) wins over the
 * EUNOMIA_DEV_LANGFUSE variable, so one run can differ from your usual setting.
 * - "off": turned off; no Docker needed.
 * - "external": LANGFUSE_HOST already points at another Langfuse, so leave it alone.
 * - "local": start the local Docker stack and use its keys.
 */
export function planDevLangfuse(sourceEnv, argv = []) {
  if (argv.includes("--no-langfuse")) {
    return "off";
  }
  if (!argv.includes("--langfuse") && isSwitchOff(sourceEnv.EUNOMIA_DEV_LANGFUSE)) {
    return "off";
  }
  const host = (sourceEnv.LANGFUSE_HOST ?? "").replace(/\/+$/, "");
  if (host !== "" && host !== LOCAL_LANGFUSE.LANGFUSE_HOST) {
    return "external";
  }
  return "local";
}

/** Fills in the local stack's host and keys; values already set in the shell or .env win. */
export function withLocalLangfuse(env) {
  return {
    ...env,
    LANGFUSE_HOST: env.LANGFUSE_HOST || LOCAL_LANGFUSE.LANGFUSE_HOST,
    LANGFUSE_PUBLIC_KEY: env.LANGFUSE_PUBLIC_KEY || LOCAL_LANGFUSE.LANGFUSE_PUBLIC_KEY,
    LANGFUSE_SECRET_KEY: env.LANGFUSE_SECRET_KEY || LOCAL_LANGFUSE.LANGFUSE_SECRET_KEY,
  };
}
