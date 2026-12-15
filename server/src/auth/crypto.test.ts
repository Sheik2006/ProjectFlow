import { describe, expect, it } from "vitest";
import {
  createAccessToken,
  hashPassword,
  verifyAccessToken,
  verifyPassword,
} from "./crypto.js";

describe("authentication cryptography", () => {
  it("verifies password hashes without accepting a different password", async () => {
    const encoded = await hashPassword("correct horse battery staple");

    await expect(verifyPassword("correct horse battery staple", encoded)).resolves.toBe(true);
    await expect(verifyPassword("incorrect password", encoded)).resolves.toBe(false);
  });

  it("rejects malformed or tampered access tokens", () => {
    const token = createAccessToken("507f1f77bcf86cd799439011");
    const [header, payload, encodedSignature] = token.split(".");
    if (!header || !payload || !encodedSignature) {
      throw new Error("Expected an access token with three segments");
    }

    const originalSignature = Buffer.from(encodedSignature, "base64url");
    const modifiedSignature = Buffer.from(originalSignature);
    modifiedSignature[0] = modifiedSignature[0]! ^ 1;
    const tamperedToken = `${header}.${payload}.${modifiedSignature.toString("base64url")}`;

    expect(verifyAccessToken(token)).toEqual({ userId: "507f1f77bcf86cd799439011" });
    expect(Buffer.from(tamperedToken.split(".")[2]!, "base64url")).not.toEqual(originalSignature);
    expect(verifyAccessToken(tamperedToken)).toBeNull();
    expect(verifyAccessToken("not-a-token")).toBeNull();
  });
});
