import type { Server, Socket } from "socket.io";
import { z } from "zod";
import { CallService } from "../services/call.service";
import { logger } from "../utils/logger";
import { createEventBudget } from "./budget";

const target = {
  callId: z.string().cuid(),
  toUserId: z.string().cuid(),
};

// Session descriptions for renegotiating a live call (for example an ICE restart
// after a network change). The first offer and answer go through the REST call
// endpoints, which also store them in the call history.
const sdpSchema = z.object({ ...target, sdp: z.string().min(10).max(20000) });

const iceCandidateSchema = z.object({
  ...target,
  candidate: z.object({
    candidate: z.string().max(2048),
    sdpMid: z.string().max(64).nullable().optional(),
    sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  }),
});

// Call management signals. "ringing": the callee's device is showing the call.
const callSignalSchema = z.object({ ...target, type: z.enum(["ringing"]) });

const callEndSchema = z.object({ ...target, reason: z.string().max(200).optional() });

export const registerCallHandlers = (io: Server, socket: Socket) => {
  const withinBudget = createEventBudget();
  const userId = socket.data.user!.sub;

  // Parses the payload and checks that both users are in the same live call.
  const authorize = async <T extends { callId: string; toUserId: string }>(
    event: string,
    schema: z.ZodType<T>,
    raw: unknown,
  ): Promise<T | null> => {
    if (!withinBudget()) {
      logger.warn("Socket event rate limit hit", { event, userId });
      return null;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      logger.warn("Rejected malformed socket payload", { event, userId });
      return null;
    }
    if (!(await CallService.isLiveCallBetween(parsed.data.callId, userId, parsed.data.toUserId))) {
      logger.warn("Rejected call event for a call the user is not in", { event, userId, callId: parsed.data.callId });
      return null;
    }
    return parsed.data;
  };

  socket.on("signal:offer", async (raw: unknown) => {
    const payload = await authorize("signal:offer", sdpSchema, raw);
    if (!payload) return;
    io.to(payload.toUserId).emit("signal:offer", { callId: payload.callId, fromUserId: userId, sdp: payload.sdp });
  });

  socket.on("signal:answer", async (raw: unknown) => {
    const payload = await authorize("signal:answer", sdpSchema, raw);
    if (!payload) return;
    io.to(payload.toUserId).emit("signal:answer", { callId: payload.callId, fromUserId: userId, sdp: payload.sdp });
  });

  socket.on("signal:ice-candidate", async (raw: unknown) => {
    const payload = await authorize("signal:ice-candidate", iceCandidateSchema, raw);
    if (!payload) return;
    io.to(payload.toUserId).emit("signal:ice-candidate", {
      callId: payload.callId,
      fromUserId: userId,
      candidate: payload.candidate,
    });
  });

  socket.on("call:signal", async (raw: unknown) => {
    const payload = await authorize("call:signal", callSignalSchema, raw);
    if (!payload) return;
    if (payload.type === "ringing" && !(await CallService.markRinging(payload.callId, userId))) {
      return;
    }
    io.to(payload.toUserId).emit("call:signal", { callId: payload.callId, fromUserId: userId, type: payload.type });
  });

  socket.on("call:end", async (raw: unknown) => {
    const payload = await authorize("call:end", callEndSchema, raw);
    if (!payload) return;
    io.to(payload.toUserId).emit("call:ended", {
      callId: payload.callId,
      fromUserId: userId,
      reason: payload.reason,
    });
  });
};
