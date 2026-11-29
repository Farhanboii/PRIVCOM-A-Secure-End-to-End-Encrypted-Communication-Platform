import http from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type Socket } from "socket.io-client";
import { createSocketServer } from "../../src/sockets";
import { testApp } from "../setup/testApp";

// Runs the app with Socket.IO on a random local port. REST calls made through
// supertest(testApp) emit to sockets connected here, because the controllers
// use the single Socket.IO server this creates.
export const startRealtimeServer = async () => {
  const server = http.createServer(testApp);
  createSocketServer(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sockets: Socket[] = [];

  const open = (token: string) =>
    new Promise<Socket>((resolve, reject) => {
      const socket = connect(url, { auth: { token }, transports: ["websocket"], reconnection: false, forceNew: true });
      sockets.push(socket);
      socket.once("connect", () => resolve(socket));
      socket.once("connect_error", reject);
    });

  const closeSockets = () => sockets.splice(0).forEach((socket) => socket.close());

  const stop = async () => {
    closeSockets();
    await new Promise((resolve) => server.close(resolve));
  };

  return { url, open, closeSockets, stop };
};

// Resolves with the event's payload, or null if it does not arrive in time.
export const nextEvent = (socket: Socket, event: string, ms = 1000) =>
  new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve(null);
    }, ms);
    function handler(payload: unknown) {
      clearTimeout(timer);
      resolve(payload);
    }
    socket.once(event, handler);
  });
