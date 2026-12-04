export function hasErrorCode(error: unknown): error is { code: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  );
}

export function hasErrorCodeValue(error: unknown, code: string): boolean {
  return hasErrorCode(error) && error.code === code;
}

export function isEnoentError(error: unknown): boolean {
  return hasErrorCodeValue(error, "ENOENT");
}

export function isEexistError(error: unknown): boolean {
  return hasErrorCodeValue(error, "EEXIST");
}

export function isEpermError(error: unknown): boolean {
  return hasErrorCodeValue(error, "EPERM");
}
