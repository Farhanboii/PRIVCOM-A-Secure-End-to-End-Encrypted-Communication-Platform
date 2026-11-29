import { CallStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../middlewares/errorHandler";

// ENDED and FAILED are final: a finished call cannot be reopened.
const ALLOWED_TRANSITIONS: Partial<Record<CallStatus, CallStatus[]>> = {
  // A call can be answered before the "ringing" signal arrives, so INITIATED may go straight to ACTIVE.
  [CallStatus.INITIATED]: [CallStatus.RINGING, CallStatus.ACTIVE, CallStatus.ENDED, CallStatus.FAILED],
  [CallStatus.RINGING]: [CallStatus.ACTIVE, CallStatus.ENDED, CallStatus.FAILED],
  [CallStatus.ACTIVE]: [CallStatus.ENDED, CallStatus.FAILED],
};

const LIVE_STATUSES: CallStatus[] = [CallStatus.INITIATED, CallStatus.RINGING, CallStatus.ACTIVE];

export class CallService {
  // Used by the socket layer: signaling is relayed only between the two people
  // in a call that is still live.
  static async isLiveCallBetween(callId: string, userA: string, userB: string) {
    const call = await prisma.callSession.findUnique({
      where: { id: callId },
      select: { initiatorId: true, recipientId: true, status: true },
    });
    if (!call || !LIVE_STATUSES.includes(call.status)) return false;
    const participants = [call.initiatorId, call.recipientId];
    return userA !== userB && participants.includes(userA) && participants.includes(userB);
  }

  // The callee's device reports that it is showing the incoming call.
  // Only the callee can do this, and only while the call has not been answered or ended.
  static async markRinging(callId: string, userId: string) {
    const result = await prisma.callSession.updateMany({
      where: { id: callId, recipientId: userId, status: CallStatus.INITIATED },
      data: { status: CallStatus.RINGING },
    });
    return result.count === 1;
  }

  static async startCall(initiatorId: string, payload: { recipientId: string; offerSdp: string }) {
    if (initiatorId === payload.recipientId) {
      throw new ApiError(400, "Cannot call yourself");
    }

    const recipient = await prisma.user.findUnique({ where: { id: payload.recipientId } });
    if (!recipient) {
      throw new ApiError(404, "Recipient not found");
    }

    const call = await prisma.callSession.create({
      data: {
        initiatorId,
        recipientId: payload.recipientId,
        // Becomes RINGING once the callee's device reports that it is ringing.
        status: CallStatus.INITIATED,
        offerSdp: payload.offerSdp,
      },
    });

    return call;
  }

  static async updateStatus(
    userId: string,
    callId: string,
    payload: { status: CallStatus; answerSdp?: string | null },
  ) {
    const call = await prisma.callSession.findUnique({ where: { id: callId } });
    if (!call) {
      throw new ApiError(404, "Call not found");
    }
    if (call.initiatorId !== userId && call.recipientId !== userId) {
      throw new ApiError(403, "Not part of this call");
    }
    if (!(ALLOWED_TRANSITIONS[call.status] ?? []).includes(payload.status)) {
      throw new ApiError(409, `Cannot change a ${call.status} call to ${payload.status}`);
    }
    if (payload.status === CallStatus.ACTIVE && call.recipientId !== userId) {
      throw new ApiError(403, "Only the person being called can answer");
    }

    const updated = await prisma.callSession.update({
      where: { id: callId },
      data: {
        status: payload.status,
        answerSdp: payload.answerSdp ?? call.answerSdp,
        startedAt: payload.status === CallStatus.ACTIVE ? new Date() : call.startedAt,
        endedAt: payload.status === CallStatus.ENDED || payload.status === CallStatus.FAILED ? new Date() : call.endedAt,
      },
    });

    return updated;
  }

  static async getRecentCalls(userId: string, limit = 25) {
    const calls = await prisma.callSession.findMany({
      where: {
        OR: [{ initiatorId: userId }, { recipientId: userId }],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    const peerIds = Array.from(
      new Set(
        calls.map((call) => (call.initiatorId === userId ? call.recipientId : call.initiatorId)),
      ),
    );

    const peers = await prisma.user.findMany({
      where: { id: { in: peerIds } },
      select: { id: true, username: true, displayName: true, email: true, avatarUrl: true },
    });
    const peerMap = new Map(peers.map((peer) => [peer.id, peer]));

    return calls.map((call) => ({
      ...call,
      peer:
        peerMap.get(call.initiatorId === userId ? call.recipientId : call.initiatorId) ?? null,
      direction: call.initiatorId === userId ? "outgoing" : "incoming",
    }));
  }
}
