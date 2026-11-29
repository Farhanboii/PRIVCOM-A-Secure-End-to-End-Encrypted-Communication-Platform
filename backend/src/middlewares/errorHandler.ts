import type { NextFunction, Request, Response } from "express";
import { logger } from "../utils/logger";

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// Errors thrown by express.json() carry a `type` and a 4xx `status`.
const isBodyParserError = (err: unknown): err is Error & { status: number; type: string } =>
  typeof err === "object" &&
  err !== null &&
  typeof (err as { status?: unknown }).status === "number" &&
  typeof (err as { type?: unknown }).type === "string";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const errorHandler = (err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ApiError) {
    logger.warn(err.message, { statusCode: err.statusCode });
    res.status(err.statusCode).json({
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }

  if (isBodyParserError(err) && err.status < 500) {
    const message = err.type === "entity.too.large" ? "Request body too large" : "Malformed request body";
    res.status(err.status).json({ message });
    return;
  }

  // Unexpected errors (database, bugs): log the details, tell the client nothing.
  logger.error("Unhandled error", { name: err.name, message: err.message, stack: err.stack });
  res.status(500).json({ message: "Internal server error" });
};
