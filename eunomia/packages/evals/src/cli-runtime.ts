export function writeEvalCliJson(payload: unknown): void {
  console.log(JSON.stringify(payload, null, 2));
}

export function failIfTrue(condition: boolean): void {
  if (condition) {
    process.exit(1);
  }
}

export function runEvalCli(main: () => Promise<void>): void {
  void main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
