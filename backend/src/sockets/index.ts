import type { Server as HTTPServer } from "http";
import type { Socket } from "socket.io";
import { Server } from "socket.io";
import { env } from "../config/env";
import { AuthService } from "../services/auth.service";
import { verifyAccessToken } from "../utils/jwt";
import { logger } from "../utils/logger";
import { registerCallHandlers } from "./calls";
import { registerMessageHandlers } from "./messages";

export type SocketServer = Server;

let ioInstance: SocketServer | null = null;

// Tokens are accepted from the handshake auth payload or the Authorization header.
// Query-string tokens are refused because URLs end up in proxy and server logs.
const extractToken = (socket: Socket) => {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === "string" && authToken.trim().length > 0) {
    return authToken;
  }

  const bearer = socket.handshake.headers.authorization;
  if (typeof bearer === "string") {
    const [scheme, token] = bearer.split(" ");
    if (scheme === "Bearer" && token) {
      return token;
    }
  }

  return null;
};

export const createSocketServer = (server: HTTPServer): SocketServer => {
  const io = new Server(server, {
    cors: { origin: env.CLIENT_ORIGINS },
    // Room for the largest valid message (64 KiB of ciphertext) plus its JSON
    // wrapper. Bigger frames close the connection before they are parsed.
    maxHttpBufferSize: 100 * 1024,
  });

  io.use(async (socket, next) => {
    const token = extractToken(socket);
    if (!token) {
      return next(new Error("Unauthorized socket handshake"));
    }

    try {
      const payload = verifyAccessToken(token);
      if (!payload.sid || !(await AuthService.isSessionActive(payload.sid, payload.sub))) {
        throw new Error("Session has ended");
      }
      socket.data.user = payload;
      socket.join(payload.sub);
      next();
    } catch {
      logger.warn("Socket authentication failed", { socketId: socket.id });
      next(new Error("Unauthorized socket handshake"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user!;
    logger.info("Socket connected", { socketId: socket.id, userId: user.sub });

    // The token was only checked at the handshake, so close the socket when the
    // token expires. The client reconnects with its refreshed token.
    if (user.exp) {
      const msUntilExpiry = user.exp * 1000 - Date.now();
      const timer = setTimeout(() => {
        socket.emit("session:expired");
        socket.disconnect(true);
      }, Math.max(msUntilExpiry, 0));
      socket.on("disconnect", () => clearTimeout(timer));
    }

    registerCallHandlers(io, socket);
    registerMessageHandlers(io, socket);

    socket.on("disconnect", (reason) => {
      logger.info("Socket disconnected", { socketId: socket.id, userId: user.sub, reason });
    });
  });

  ioInstance = io;
  return io;
};

export const getSocketServer = (): SocketServer => {
  if (!ioInstance) {
    throw new Error("Socket server not initialized");
  }
  return ioInstance;
};
