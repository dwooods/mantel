import { describe, expect, it } from "vitest";
import { isSignedOut } from "../worker/errors";

describe("isSignedOut", () => {
  it("treats the library's auth failure as signed out", () => {
    expect(isSignedOut({ name: "AuthenticationError", code: "AUTH_FAILED" })).toBe(true);
  });

  it("treats a refreshed credential that could not be saved as signed out (skylight-mcp 1.20.0)", () => {
    expect(isSignedOut({ name: "CredentialSaveError", code: "CREDENTIAL_SAVE_FAILED" })).toBe(true);
    // Either field alone is enough, in case one is lost crossing the object boundary.
    expect(isSignedOut({ name: "CredentialSaveError", code: "ERROR" })).toBe(true);
    expect(isSignedOut({ name: "Error", code: "CREDENTIAL_SAVE_FAILED" })).toBe(true);
  });

  it("does not treat other failures as signed out", () => {
    for (const error of [
      { name: "Error", code: "ERROR" },
      { name: "SkylightError", code: "RATE_LIMITED" },
      { name: "SkylightSetupError", code: "expired" },
      {},
      null,
      undefined,
    ]) {
      expect(isSignedOut(error), JSON.stringify(error)).toBe(false);
    }
  });
});
