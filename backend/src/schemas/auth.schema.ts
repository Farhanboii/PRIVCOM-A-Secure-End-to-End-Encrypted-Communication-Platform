import { z } from "zod";

// Emails are stored and compared in lowercase, so "Alice@x.com" and "alice@x.com"
// are the same account (phone keyboards often capitalise the first letter).
const emailSchema = z.string().trim().toLowerCase().email();

const passwordSchema = z
  .string()
  .min(12)
  .regex(/[A-Z]/, "Must include uppercase")
  .regex(/[a-z]/, "Must include lowercase")
  .regex(/[0-9]/, "Must include number")
  .regex(/[^A-Za-z0-9]/, "Must include symbol");

export const registerSchema = z.object({
  email: emailSchema,
  username: z.string().min(3).max(32),
  password: passwordSchema,
  displayName: z.string().min(1).max(64).optional(),
  identityKeyPublic: z.string().min(32),
  notificationPubKey: z.string().optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(20),
});
