import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../middlewares/errorHandler";
import { KeyService } from "../services/key.service";

const requireUser = (req: Request) => {
  if (!req.user) {
    throw new ApiError(401, "Unauthorized");
  }
  return req.user;
};

export class KeyController {
  static registerBundle = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const bundle = await KeyService.registerBundle(requireUser(req).sub, req.body);
      res.status(201).json(bundle);
    } catch (error) {
      next(error);
    }
  };

  static addPreKeys = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await KeyService.addOneTimePreKeys(requireUser(req).sub, req.body.oneTimePreKeys);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  };

  static status = async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await KeyService.getStatus(requireUser(req).sub));
    } catch (error) {
      next(error);
    }
  };

  static getIdentity = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userId } = req.params as { userId: string };
      res.json(await KeyService.getIdentity(userId));
    } catch (error) {
      next(error);
    }
  };

  static getBundle = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userId } = req.params as { userId: string };
      const bundle = await KeyService.consumeBundle(userId);
      res.json(bundle);
    } catch (error) {
      next(error);
    }
  };
}
