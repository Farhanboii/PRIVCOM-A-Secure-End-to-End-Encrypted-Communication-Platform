import type { Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { env } from "../config/env";

const FIFTEEN_MINUTES = 15 * 60 * 1000;

const clientIp = (req: Request) => ipKeyGenerator(req.ip ?? "unknown");

// Applies to every request from one IP.
export const globalLimiter = rateLimit({
  windowMs: FIFTEEN_MINUTES,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many requests. Try again later." },
});

// Password guessing: 5 failed logins per account per IP in 15 minutes.
// Successful logins do not count.
export const loginLimiter = rateLimit({
  windowMs: FIFTEEN_MINUTES,
  limit: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${clientIp(req)}:${String(req.body?.email ?? "").toLowerCase()}`,
  message: { message: "Too many failed login attempts. Try again later." },
});

// Account creation spam. Turned off in the test suite, which registers many users.
export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === "test",
  message: { message: "Too many accounts created from this address. Try again later." },
});

// Fetching a key bundle uses up one of the owner's one-time pre-keys, so one
// user must not be able to drain someone else's pool.
export const keyBundleLimiter = rateLimit({
  windowMs: FIFTEEN_MINUTES,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.sub ?? clientIp(req),
  message: { message: "Too many key bundle requests. Try again later." },
});
