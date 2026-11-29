import { Router } from "express";
import { MessageController } from "../controllers/message.controller";
import { authenticate } from "../middlewares/authenticate";
import { validate } from "../middlewares/validate";
import {
  ackBodySchema,
  ackParamsSchema,
  conversationParamsSchema,
  conversationQuerySchema,
  resendRequestSchema,
  sendMessageSchema,
} from "../schemas/message.schema";

export const messageRouter = Router();

messageRouter.post("/", authenticate, validate(sendMessageSchema), MessageController.send);
messageRouter.post("/resend-requests", authenticate, validate(resendRequestSchema), MessageController.requestResends);
messageRouter.get("/recent", authenticate, MessageController.recentConversations);
messageRouter.get(
  "/conversation/:userId",
  authenticate,
  validate(conversationParamsSchema, "params"),
  validate(conversationQuerySchema, "query"),
  MessageController.conversation,
);
messageRouter.post(
  "/:messageId/ack",
  authenticate,
  validate(ackParamsSchema, "params"),
  validate(ackBodySchema),
  MessageController.acknowledge,
);
