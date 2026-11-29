import type { NextFunction, Request, Response } from "express";
import { getSocketServer } from "../sockets";
import { notifyMessageStored } from "../sockets/notify";
import { MessageService } from "../services/message.service";
import { ApiError } from "../middlewares/errorHandler";

export class MessageController {
  static send = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const message = await MessageService.sendMessage(req.user.sub, req.body);

      try {
        notifyMessageStored(getSocketServer(), message);
      } catch (socketError) {
        // Ignore Socket.IO errors to avoid breaking API response
      }

      res.status(201).json(message);
    } catch (error) {
      next(error);
    }
  };

  static conversation = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const { userId } = req.params as { userId: string };
      const query = req.query as unknown as { limit?: number };
      const messages = await MessageService.getConversation(
        req.user.sub,
        userId,
        query.limit ?? 50,
      );
      res.json(messages);
    } catch (error) {
      next(error);
    }
  };

  static recentConversations = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const summaries = await MessageService.getRecentConversations(req.user.sub, 25);
      res.json(summaries);
    } catch (error) {
      next(error);
    }
  };

  // The recipient's device could not decrypt these messages (they were encrypted
  // for a device it replaced). Each sender is told which ones to send again.
  static requestResends = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const accepted = await MessageService.requestResends(
        req.user.sub,
        req.body.messageIds,
        req.body.identityKeyPublic,
      );

      try {
        const io = getSocketServer();
        const bySender = new Map<string, string[]>();
        accepted.forEach(({ id, senderId }) => bySender.set(senderId, [...(bySender.get(senderId) ?? []), id]));
        bySender.forEach((messageIds, senderId) =>
          io.to(senderId).emit("message:resend-request", { fromUserId: req.user!.sub, messageIds }),
        );
      } catch (socketError) {
        // The sender also finds pending requests when it next loads the conversation.
      }

      res.json({ accepted: accepted.map(({ id }) => id) });
    } catch (error) {
      next(error);
    }
  };

  static acknowledge = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const { messageId } = req.params as { messageId: string };
      const updated = await MessageService.acknowledgeMessage(req.user.sub, messageId, req.body.status);

      try {
        const io = getSocketServer();
        io.to(updated.senderId).emit("message:ack", {
          messageId: updated.id,
          status: req.body.status,
          timestamp: new Date(),
        });
      } catch (socketError) {
        // no-op
      }

      res.json(updated);
    } catch (error) {
      next(error);
    }
  };
}
