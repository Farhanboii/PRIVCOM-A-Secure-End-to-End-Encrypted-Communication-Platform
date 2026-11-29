import type { TokenPayload } from "./token";

declare module "socket.io" {
  interface Socket {
    data: {
      user?: TokenPayload;
      [key: string]: unknown;
    };
  }

  interface ServerToClientEvents {
    "session:expired": void;
  }
}
