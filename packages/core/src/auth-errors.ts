const AUTHENTICATION_ERROR_PATTERN =
  /(AUTH_KEY_[A-Z_]+|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_REQUIRED)/;

export function authenticationErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as {
    code?: unknown;
    text?: unknown;
    message?: unknown;
  };
  const text = [candidate.code, candidate.text, candidate.message]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  return AUTHENTICATION_ERROR_PATTERN.exec(text)?.[1] ?? null;
}

export function isAuthenticationError(error: unknown): boolean {
  return authenticationErrorCode(error) !== null;
}

export function isAuthenticationErrorCode(code: string): boolean {
  return AUTHENTICATION_ERROR_PATTERN.test(code);
}
