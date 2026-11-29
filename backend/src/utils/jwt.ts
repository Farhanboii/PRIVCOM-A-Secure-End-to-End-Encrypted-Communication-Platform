import jwt from "jsonwebtoken";
import { env } from "../config/env";
import type { TokenPayload } from "../types/token";

const ACCESS_TOKEN_TTL = "15m";

// Only HS256 is accepted, so a token cannot pick a weaker algorithm (or "none").
const ALGORITHM = "HS256";

export const signAccessToken = (payload: TokenPayload) =>
  jwt.sign(payload, env.JWT_SECRET, { expiresIn: ACCESS_TOKEN_TTL, algorithm: ALGORITHM });

export const verifyAccessToken = (token: string): TokenPayload => {
  return jwt.verify(token, env.JWT_SECRET, { algorithms: [ALGORITHM] }) as TokenPayload;
};
