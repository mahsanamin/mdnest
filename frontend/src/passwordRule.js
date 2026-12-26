// The one password rule, for a password a person chooses and for a temporary
// one an admin types for them. The server enforces the same rule
// (MinPasswordLength in backend/handlers/auth.go); keep them equal.
export const MIN_PASSWORD_LENGTH = 6;

// The message for a password that breaks the rule, or '' when it is fine.
export function passwordProblem(pw) {
  return [...(pw || '')].length < MIN_PASSWORD_LENGTH ? `Password must be at least ${MIN_PASSWORD_LENGTH} characters` : '';
}
