import type { Server, Socket } from "socket.io";
import { ApiError } from "../middlewares/errorHandler";
import { sendMessageSchema } from "../schemas/message.schema";
import { MessageService } from "../services/message.service";
import { logger } from "../utils/logger";
import { createEventBudget } from "./budget";
import { notifyMessageStored } from "./notify";

type Ack = (response: { ok: true; message: unknown } | { ok: false; error: string }) => void;

// message:encrypted sends an already encrypted message over the socket instead
// of POST /api/messages. Same validation and storage; the sender gets the stored
// message back through the acknowledgement callback.
export const registerMessageHandlers = (io: Server, socket: Socket) => {
  const withinBudget = createEventBudget(30, 10_000);
  const userId = socket.data.user!.sub;

  socket.on("message:encrypted", async (raw: unknown, ack?: Ack) => {
    const reply: Ack = typeof ack === "function" ? ack : () => undefined;
    if (!withinBudget()) {
      logger.warn("Socket event rate limit hit", { event: "message:encrypted", userId });
      return reply({ ok: false, error: "Too many messages. Try again shortly." });
    }
    const parsed = sendMessageSchema.safeParse(raw);
    if (!parsed.success) {
      return reply({ ok: false, error: "Validation error" });
    }
    try {
      // Same shape the REST route passes on after validation.
      const input = parsed.data as Parameters<typeof MessageService.sendMessage>[1];
      const message = await MessageService.sendMessage(userId, input);
      notifyMessageStored(io, message);
      reply({ ok: true, message });
    } catch (error) {
      if (error instanceof ApiError) {
        return reply({ ok: false, error: error.message });
      }
      logger.error("Failed to store socket message", error);
      reply({ ok: false, error: "Could not send the message" });
    }
  });
};
