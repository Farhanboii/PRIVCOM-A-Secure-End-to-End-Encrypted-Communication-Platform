import type { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma";
import { ApiError } from "../middlewares/errorHandler";

export class UserController {
  static searchByEmail = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const { email } = req.query as { email: string };
      const user = await prisma.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select: {
          id: true,
          email: true,
          username: true,
          displayName: true,
          avatarUrl: true,
        },
      });
      if (!user) {
        throw new ApiError(404, "User not found");
      }
      res.json(user);
    } catch (error) {
      next(error);
    }
  };
}
