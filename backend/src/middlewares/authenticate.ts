import type { NextFunction, Request, Response } from "express";
import { AuthService } from "../services/auth.service";
import { verifyAccessToken } from "../utils/jwt";
import { ApiError } from "./errorHandler";

const extractToken = (header?: string) => {
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) return null;
  return token;
};

export const authenticate = async (req: Request, _res: Response, next: NextFunction) => {
  const rawToken = extractToken(req.headers.authorization);
  if (!rawToken) {
    return next(new ApiError(401, "Missing or invalid Authorization header"));
  }

  let payload;
  try {
    payload = verifyAccessToken(rawToken);
  } catch {
    return next(new ApiError(401, "Invalid or expired token"));
  }

  try {
    // Reject tokens whose session was ended by logout, even before they expire.
    if (!payload.sid || !(await AuthService.isSessionActive(payload.sid, payload.sub))) {
      return next(new ApiError(401, "Session has ended"));
    }
  } catch (error) {
    return next(error);
  }

  req.user = payload;
  return next();
};
