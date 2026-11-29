import type { Request, Response, NextFunction } from "express";
import { prisma } from "../config/prisma";
import { AuthService } from "../services/auth.service";
import { ApiError } from "../middlewares/errorHandler";

export class AuthController {
  static register = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userAgent =
        typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined;
      const context: { userAgent?: string; ipAddress?: string } = {};
      if (userAgent) context.userAgent = userAgent;
      if (req.ip) context.ipAddress = req.ip;

      const result = await AuthService.register(
        {
          email: req.body.email,
          username: req.body.username,
          password: req.body.password,
          displayName: req.body.displayName,
          identityKeyPublic: req.body.identityKeyPublic,
          notificationPubKey: req.body.notificationPubKey,
        },
        context,
      );
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  };

  static login = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userAgent =
        typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined;
      const context: { userAgent?: string; ipAddress?: string } = {};
      if (userAgent) context.userAgent = userAgent;
      if (req.ip) context.ipAddress = req.ip;

      const result = await AuthService.login(
        { email: req.body.email, password: req.body.password },
        context,
      );
      res.json(result);
    } catch (error) {
      next(error);
    }
  };

  static refresh = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await AuthService.refresh(req.body.refreshToken);
      res.json(result);
    } catch (error) {
      next(error);
    }
  };

  static logout = async (req: Request, res: Response, next: NextFunction) => {
    try {
      await AuthService.logout(req.body.refreshToken);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  };

  static me = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
      if (!user) {
        throw new ApiError(404, "User not found");
      }
      const { passwordHash, ...safe } = user;
      res.json(safe);
    } catch (error) {
      next(error);
    }
  };
}
