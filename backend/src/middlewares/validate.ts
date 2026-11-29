import type { NextFunction, Request, Response } from "express";
import { ZodError, type ZodTypeAny } from "zod";
import { ApiError } from "./errorHandler";

type ValidateTarget = "body" | "query" | "params";

export const validate =
  (schema: ZodTypeAny, target: ValidateTarget = "body") =>
  (req: Request, _res: Response, next: NextFunction) => {
    try {
      const parsed = schema.parse(req[target]);
      if (target === "query") {
        const query = req.query as Record<string, unknown>;
        Object.keys(query).forEach((key) => delete query[key]);
        Object.assign(query, parsed as Record<string, unknown>);
      } else {
        req[target] = parsed;
      }
      return next();
    } catch (error) {
      // Return only the field paths and messages, not the full Zod error object.
      const issues =
        error instanceof ZodError
          ? error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
          : undefined;
      return next(new ApiError(422, "Validation error", issues));
    }
  };
