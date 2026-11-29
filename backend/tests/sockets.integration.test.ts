import http from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import request from "supertest";
import { io as connect, type Socket } from "socket.io-client";
import { env } from "../src/config/env";
import { createSocketServer } from "../src/sockets";
import { registerUser } from "./helpers/auth";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";

let server: http.Server;
let url: string;
const openSockets: Socket[] = [];

const open = (options: Parameters<typeof connect>[1]) =>
  new Promise<Socket>((resolve, reject) => {
    const socket = connect(url, { ...options, transports: ["websocket"], reconnection: false, forceNew: true });
    openSockets.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (error) => reject(error));
  });

describe("Socket.IO security", () => {
  beforeAll(async () => {
    server = http.createServer(testApp);
    createSocketServer(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(async () => {
    await resetDatabaseState();
  });

  afterEach(() => {
    openSockets.splice(0).forEach((socket) => socket.close());
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await shutdownTestResources();
  });

  it("rejects connections without a token or with a token in the URL", async () => {
    const { tokens } = await registerUser();
    await expect(open({})).rejects.toThrow("Unauthorized");
    await expect(open({ query: { token: tokens.accessToken } })).rejects.toThrow("Unauthorized");
    await expect(open({ auth: { token: tokens.accessToken } })).resolves.toBeTruthy();
  });

  it("rejects tokens whose session was logged out", async () => {
    const { tokens } = await registerUser();
    await request(testApp).post("/api/auth/logout").send({ refreshToken: tokens.refreshToken }).expect(204);
    await expect(open({ auth: { token: tokens.accessToken } })).rejects.toThrow("Unauthorized");
  });

  it("disconnects a socket when its access token expires", async () => {
    const { user, tokens } = await registerUser();
    const { sid } = jwt.decode(tokens.accessToken) as { sid: string };
    const shortLived = jwt.sign({ sub: user.id, sid, email: "x", username: "x" }, env.JWT_SECRET, { expiresIn: "1s" });

    const socket = await open({ auth: { token: shortLived } });
    const reason = await new Promise((resolve) => socket.once("disconnect", resolve));
    expect(reason).toBe("io server disconnect");
  });
});
