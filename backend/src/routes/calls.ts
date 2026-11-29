import { Router } from "express";
import { CallController } from "../controllers/call.controller";
import { authenticate } from "../middlewares/authenticate";
import { validate } from "../middlewares/validate";
import { startCallSchema, updateCallBodySchema, updateCallParamsSchema } from "../schemas/call.schema";

export const callRouter = Router();

callRouter.post("/start", authenticate, validate(startCallSchema), CallController.start);
callRouter.get("/history", authenticate, CallController.history);
callRouter.post(
  "/:callId/status",
  authenticate,
  validate(updateCallParamsSchema, "params"),
  validate(updateCallBodySchema),
  CallController.updateStatus,
);
