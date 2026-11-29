import type { TokenPayload } from "./token";

declare module "socket.io" {
  interface Socket {
    data: {
      user?: TokenPayload;
      [key: string]: unknown;
    };
  }

  interface ServerToClientEvents {
    "message:stored": Record<string, unknown>;
    "message:ack": { messageId: string; status: "delivered" | "read"; timestamp: Date };
    "message:resend-request": { fromUserId: string; messageIds: string[] };
    "session:expired": void;
  }
}
