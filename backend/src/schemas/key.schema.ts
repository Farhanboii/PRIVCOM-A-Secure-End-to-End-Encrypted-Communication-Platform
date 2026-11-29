import { z } from "zod";

// Curve25519 public keys are 33 bytes (44 base64 chars) and signatures 64 bytes
// (88 chars). The upper bounds only stop oversized payloads.
const publicKey = z.string().min(32).max(256);

export const oneTimePreKeySchema = z.object({
  keyId: z.number().int().nonnegative(),
  publicKey,
});

const oneTimePreKeys = z.array(oneTimePreKeySchema).min(1).max(100);

export const keyBundleSchema = z.object({
  deviceLabel: z.string().max(64).optional(),
  registrationId: z.number().int().positive(),
  identityKeyPublic: publicKey,
  signedPreKeyPublic: publicKey,
  signedPreKeySignature: publicKey,
  signedPreKeyId: z.number().int().nonnegative().optional(),
  oneTimePreKeys,
});

export const addPreKeysSchema = z.object({ oneTimePreKeys });

export const bundleParamsSchema = z.object({
  userId: z.string().cuid(),
});
