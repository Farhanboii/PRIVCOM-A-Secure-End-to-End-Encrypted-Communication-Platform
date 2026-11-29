import crypto from "crypto";

export const generateRefreshToken = () => crypto.randomBytes(48).toString("hex");

// Refresh tokens are stored only as SHA-256 hashes, so a database leak does not
// hand out working sessions. The tokens are 384 random bits, so a fast hash is enough.
export const hashRefreshToken = (token: string) =>
  crypto.createHash("sha256").update(token).digest("hex");
