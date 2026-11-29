import type { NextFunction, Request, Response } from "express";
import { CallStatus } from "@prisma/client";
import { CallService } from "../services/call.service";
import { ApiError } from "../middlewares/errorHandler";
import { getSocketServer } from "../sockets";

export class CallController {
  static start = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const body = req.body as { recipientId: string; offerSdp: string };
      const call = await CallService.startCall(req.user.sub, {
        recipientId: body.recipientId,
        offerSdp: body.offerSdp,
      });

      try {
        const io = getSocketServer();
        if (call.offerSdp) {
          io.to(call.recipientId).emit("call:incoming", {
            callId: call.id,
            fromUserId: call.initiatorId,
            offerSdp: call.offerSdp,
          });
        }
      } catch (socketError) {
        // swallow socket notifications
      }

      res.status(201).json(call);
    } catch (error) {
      next(error);
    }
  };

  static updateStatus = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const body = req.body as { status: CallStatus; answerSdp?: string };
      if (body.status === CallStatus.ACTIVE && !body.answerSdp) {
        throw new ApiError(400, "answerSdp is required when activating a call");
      }
      const params = req.params as { callId: string };
      const updatePayload: { status: CallStatus; answerSdp?: string | null } = {
        status: body.status,
      };
      if (body.answerSdp !== undefined) {
        updatePayload.answerSdp = body.answerSdp;
      }
      const call = await CallService.updateStatus(req.user.sub, params.callId, updatePayload);

      try {
        const io = getSocketServer();
        const target = call.initiatorId === req.user.sub ? call.recipientId : call.initiatorId;
        if (call.status === CallStatus.ACTIVE && call.answerSdp) {
          io.to(target).emit("call:answered", {
            callId: call.id,
            fromUserId: req.user.sub,
            answerSdp: call.answerSdp,
          });
        } else if (call.status === CallStatus.ENDED || call.status === CallStatus.FAILED) {
          io.to(target).emit("call:ended", {
            callId: call.id,
            fromUserId: req.user.sub,
            status: call.status,
          });
        }
      } catch (socketError) {
        // ignore
      }

      res.json(call);
    } catch (error) {
      next(error);
    }
  };

  static history = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, "Unauthorized");
      }
      const calls = await CallService.getRecentCalls(req.user.sub, 25);
      res.json(calls);
    } catch (error) {
      next(error);
    }
  };
}
