import process from "node:process";

const MAX_POSITIONAL_PATH_ARGS = 1;

type FlagConsumer = (args: string[], index: number) => number | undefined;

export function normalizedCliArgs(argv: string[]): string[] {
  return argv.filter((arg) => arg !== "--");
}

export function parseFromProcessArgv<T>(parseArgs: (argv: string[]) => T): T {
  return parseArgs(process.argv.slice(2));
}

/**
 * Parses policy-audit CLI argv with at most one positional path argument.
 *
 * The caller handles known flags through `consumeFlag` and returns how many
 * extra args were consumed after the current flag (usually 0 or 1).
 */
export function parseSinglePathCliArgs(argv: string[], consumeFlag: FlagConsumer): string[] {
  const normalizedArgs = normalizedCliArgs(argv);
  const positional: string[] = [];

  for (let i = 0; i < normalizedArgs.length; i += 1) {
    const arg = normalizedArgs[i];
    if (arg.startsWith("--")) {
      const consumed = consumeFlag(normalizedArgs, i);
      if (consumed === undefined) {
        throw new Error(`unknown flag: ${arg}`);
      }
      i += consumed;
      continue;
    }

    positional.push(arg);
  }

  assertAtMostOnePositionalPathArg(positional);
  return positional;
}

export function requiredFlagValueOrThrow(args: string[], index: number, flagName: string): string {
  const nextArg = args[index + 1];
  if (nextArg === undefined || nextArg.length === 0 || nextArg.startsWith("--")) {
    throw new Error(`${flagName} requires a path value`);
  }

  return nextArg;
}

export function consumeBooleanFlag(
  args: string[],
  index: number,
  flagName: string,
  onMatch: () => void,
): number | undefined {
  if (args[index] !== flagName) {
    return undefined;
  }

  onMatch();
  return 0;
}

export function consumePathValueFlag(
  args: string[],
  index: number,
  flagName: string,
  onMatch: (value: string) => void,
): number | undefined {
  if (args[index] !== flagName) {
    return undefined;
  }

  onMatch(requiredFlagValueOrThrow(args, index, flagName));
  return 1;
}

export function assertAtMostOnePositionalPathArg(positional: string[]): void {
  if (positional.length > MAX_POSITIONAL_PATH_ARGS) {
    throw new Error("expected at most one positional path argument");
  }
}
