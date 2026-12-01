/**
 * Which library errors mean "Mantel has no usable Skylight sign-in".
 *
 * The library exports no error classes, so these are matched by name and code.
 * skylight-mcp 1.20.0 adds CredentialSaveError: a refreshed credential could not be
 * saved, the unsaved one is dropped, and the importer must treat it as signed out.
 * Matching it here before the upgrade means the upgrade cannot silently turn a
 * signed-out state into "Skylight unavailable".
 */
const SIGNED_OUT_NAMES = new Set(["AuthenticationError", "CredentialSaveError"]);
const SIGNED_OUT_CODES = new Set(["AUTH_FAILED", "CREDENTIAL_SAVE_FAILED"]);

export function isSignedOut(error: { name?: unknown; code?: unknown } | null | undefined): boolean {
  if (!error) return false;
  return (
    (typeof error.name === "string" && SIGNED_OUT_NAMES.has(error.name)) ||
    (typeof error.code === "string" && SIGNED_OUT_CODES.has(error.code))
  );
}
