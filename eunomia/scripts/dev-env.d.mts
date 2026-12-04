type Env = Record<string, string | undefined>;

export function buildDevEnvironment(sourceEnv: Env): Env;
export const LOCAL_LANGFUSE: {
  LANGFUSE_HOST: string;
  LANGFUSE_PUBLIC_KEY: string;
  LANGFUSE_SECRET_KEY: string;
};
export function isSwitchOff(value: string | undefined): boolean;
export function planDevLangfuse(sourceEnv: Env, argv?: string[]): "off" | "external" | "local";
export function withLocalLangfuse(env: Env): Env;
