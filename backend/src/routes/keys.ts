import { Router } from "express";
import { KeyController } from "../controllers/key.controller";
import { authenticate } from "../middlewares/authenticate";
import { keyBundleLimiter } from "../middlewares/rateLimiters";
import { validate } from "../middlewares/validate";
import { addPreKeysSchema, bundleParamsSchema, keyBundleSchema } from "../schemas/key.schema";

export const keyRouter = Router();

keyRouter.post("/register", authenticate, validate(keyBundleSchema), KeyController.registerBundle);
keyRouter.post("/prekeys", authenticate, validate(addPreKeysSchema), KeyController.addPreKeys);
keyRouter.get("/status", authenticate, KeyController.status);
keyRouter.get("/identity/:userId", authenticate, validate(bundleParamsSchema, "params"), KeyController.getIdentity);
keyRouter.get(
  "/bundle/:userId",
  authenticate,
  keyBundleLimiter,
  validate(bundleParamsSchema, "params"),
  KeyController.getBundle,
);
