import type { TokenPayload } from "./token";

declare module "socket.io" {
  interface Socket {
    data: {
      user?: TokenPayload;
      [key: string]: unknown;
    };
  }

  interface ServerToClientEvents {
    "call:incoming": { callId: string; fromUserId: string; offerSdp: string };
    "call:answered": { callId: string; fromUserId: string; answerSdp: string };
    "call:ended": { callId: string; fromUserId: string; status?: string; reason?: string };
    "call:signal": { callId: string; fromUserId: string; type: "ringing" };
    "signal:offer": { callId: string; fromUserId: string; sdp: string };
    "signal:answer": { callId: string; fromUserId: string; sdp: string };
    "signal:ice-candidate": { callId: string; fromUserId: string; candidate: Record<string, unknown> };
    "message:stored": Record<string, unknown>;
    "message:ack": { messageId: string; status: "delivered" | "read"; timestamp: Date };
    "message:resend-request": { fromUserId: string; messageIds: string[] };
    "session:expired": void;
  }
}
