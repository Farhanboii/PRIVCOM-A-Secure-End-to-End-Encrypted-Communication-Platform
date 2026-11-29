import request from "supertest";
import type { Socket } from "socket.io-client";
import { prisma } from "../src/config/prisma";
import { registerUser } from "./helpers/auth";
import { nextEvent, startRealtimeServer } from "./helpers/realtime";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";

// Proposal, phase 7: "test ... real-time communication". Covers the Socket.IO
// events listed in the proposal: message:encrypted, message:stored, message:ack,
// call:incoming, call:answered, call:ended, call:signal, signal:offer,
// signal:answer and signal:ice-candidate.

type Realtime = Awaited<ReturnType<typeof startRealtimeServer>>;
type SendAck = { ok: true; message: { id: string } } | { ok: false; error: string };

const UNKNOWN_ID = "cjld2cjxh0000qzrmn831i7rn";
const CIPHERTEXT = JSON.stringify({ type: 1, body: "MwgBEiEFexampleciphertext" });
const HEADER = { protocol: "signal", messageType: "whisper", ratchetKey: "BXexample", counter: 0, previousCounter: 0 };

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const sendOverSocket = (socket: Socket, payload: unknown) =>
  socket.timeout(5000).emitWithAck("message:encrypted", payload) as Promise<SendAck>;

describe("Real-time communication", () => {
  let rt: Realtime;

  beforeAll(async () => {
    rt = await startRealtimeServer();
  });

  beforeEach(async () => {
    await resetDatabaseState();
  });

  afterEach(() => {
    rt.closeSockets();
  });

  afterAll(async () => {
    await rt.stop();
    await shutdownTestResources();
  });

  const threeUsers = async () => ({
    alice: await registerUser({ email: "alice@example.com", username: "alice" }),
    bob: await registerUser({ email: "bob@example.com", username: "bob" }),
    eve: await registerUser({ email: "eve@example.com", username: "eve" }),
  });

  describe("messages", () => {
    it("message:encrypted stores the ciphertext and pushes message:stored to the recipient only", async () => {
      const { alice, bob, eve } = await threeUsers();
      const aliceSocket = await rt.open(alice.tokens.accessToken);
      const bobSocket = await rt.open(bob.tokens.accessToken);
      const eveSocket = await rt.open(eve.tokens.accessToken);

      const toBob = nextEvent(bobSocket, "message:stored");
      const toEve = nextEvent(eveSocket, "message:stored");
      const ack = await sendOverSocket(aliceSocket, {
        recipientId: bob.user.id,
        ciphertext: CIPHERTEXT,
        messageType: "TEXT",
        ratchetHeader: HEADER,
      });

      expect(ack.ok).toBe(true);
      const messageId = ack.ok ? ack.message.id : "";
      expect(await toBob).toMatchObject({
        messageId,
        senderId: alice.user.id,
        ciphertext: CIPHERTEXT,
        ratchetHeader: HEADER,
      });
      expect(await toEve).toBeNull();

      const stored = await prisma.message.findUnique({ where: { id: messageId } });
      expect(stored).toMatchObject({
        senderId: alice.user.id,
        recipientId: bob.user.id,
        ciphertext: CIPHERTEXT,
        ratchetHeader: HEADER,
      });
    });

    it("rejects invalid message:encrypted payloads and stores nothing", async () => {
      const { alice, bob } = await threeUsers();
      const socket = await rt.open(alice.tokens.accessToken);

      const invalid = [
        { recipientId: bob.user.id },
        { recipientId: "not-a-cuid", ciphertext: CIPHERTEXT },
        { recipientId: bob.user.id, ciphertext: "" },
        { recipientId: bob.user.id, ciphertext: "x".repeat(65537) },
        { recipientId: bob.user.id, ciphertext: CIPHERTEXT, messageType: "EXEC" },
        "just a string",
      ];
      for (const payload of invalid) {
        expect(await sendOverSocket(socket, payload)).toEqual({ ok: false, error: "Validation error" });
      }
      expect(await sendOverSocket(socket, { recipientId: UNKNOWN_ID, ciphertext: CIPHERTEXT })).toEqual({
        ok: false,
        error: "Recipient not found",
      });
      expect(await prisma.message.count()).toBe(0);
    });

    it("accepts the largest valid message and drops connections that send oversized frames", async () => {
      const { alice, bob } = await threeUsers();
      const socket = await rt.open(alice.tokens.accessToken);
      const largest = await sendOverSocket(socket, { recipientId: bob.user.id, ciphertext: "x".repeat(65536) });
      expect(largest.ok).toBe(true);

      const closed = new Promise((resolve) => socket.once("disconnect", resolve));
      socket.emit("message:encrypted", { recipientId: bob.user.id, ciphertext: "x".repeat(200 * 1024) });
      expect(await closed).toBe("transport close");
      expect(await prisma.message.count()).toBe(1);
    });

    it("pushes messages sent over REST as well", async () => {
      const { alice, bob } = await threeUsers();
      const bobSocket = await rt.open(bob.tokens.accessToken);
      const pushed = nextEvent(bobSocket, "message:stored");

      const res = await request(testApp)
        .post("/api/messages")
        .set(bearer(alice.tokens.accessToken))
        .send({ recipientId: bob.user.id, ciphertext: CIPHERTEXT })
        .expect(201);

      expect(await pushed).toMatchObject({ messageId: res.body.id, senderId: alice.user.id });
    });

    it("sends message:ack to the sender for delivery and read receipts", async () => {
      const { alice, bob } = await threeUsers();
      const aliceSocket = await rt.open(alice.tokens.accessToken);
      const sent = await request(testApp)
        .post("/api/messages")
        .set(bearer(alice.tokens.accessToken))
        .send({ recipientId: bob.user.id, ciphertext: CIPHERTEXT })
        .expect(201);

      for (const status of ["delivered", "read"] as const) {
        const ack = nextEvent(aliceSocket, "message:ack");
        await request(testApp)
          .post(`/api/messages/${sent.body.id}/ack`)
          .set(bearer(bob.tokens.accessToken))
          .send({ status })
          .expect(200);
        expect(await ack).toMatchObject({ messageId: sent.body.id, status });
      }

      const stored = await prisma.message.findUnique({ where: { id: sent.body.id } });
      expect(stored?.deliveredAt).toBeInstanceOf(Date);
      expect(stored?.readAt).toBeInstanceOf(Date);
    });
  });

  describe("calls", () => {
    const startCall = async (callerToken: string, calleeId: string) =>
      request(testApp)
        .post("/api/calls/start")
        .set(bearer(callerToken))
        .send({ recipientId: calleeId, offerSdp: "v=0 offer sdp for the test" })
        .expect(201);

    const statusOf = async (callId: string) =>
      (await prisma.callSession.findUnique({ where: { id: callId } }))?.status;

    it("runs a call from offer to hang-up over the proposal's events", async () => {
      const { alice, bob } = await threeUsers();
      const caller = await rt.open(alice.tokens.accessToken);
      const callee = await rt.open(bob.tokens.accessToken);

      // call:incoming carries the offer to the callee.
      const incoming = nextEvent(callee, "call:incoming");
      const call = await startCall(alice.tokens.accessToken, bob.user.id);
      const callId = call.body.id as string;
      expect(await incoming).toMatchObject({ callId, fromUserId: alice.user.id, offerSdp: "v=0 offer sdp for the test" });
      expect(await statusOf(callId)).toBe("INITIATED");

      // Only the callee can report ringing (call:signal).
      let signal = nextEvent(callee, "call:signal");
      caller.emit("call:signal", { callId, toUserId: bob.user.id, type: "ringing" });
      expect(await signal).toBeNull();
      expect(await statusOf(callId)).toBe("INITIATED");

      signal = nextEvent(caller, "call:signal");
      callee.emit("call:signal", { callId, toUserId: alice.user.id, type: "ringing" });
      expect(await signal).toEqual({ callId, fromUserId: bob.user.id, type: "ringing" });
      expect(await statusOf(callId)).toBe("RINGING");

      // call:answered carries the answer back to the caller.
      const answered = nextEvent(caller, "call:answered");
      await request(testApp)
        .post(`/api/calls/${callId}/status`)
        .set(bearer(bob.tokens.accessToken))
        .send({ status: "ACTIVE", answerSdp: "v=0 answer sdp for the test" })
        .expect(200);
      expect(await answered).toMatchObject({ callId, fromUserId: bob.user.id, answerSdp: "v=0 answer sdp for the test" });

      // signal:offer, signal:answer and signal:ice-candidate are relayed during the call.
      const offer = nextEvent(callee, "signal:offer");
      caller.emit("signal:offer", { callId, toUserId: bob.user.id, sdp: "v=0 restart offer" });
      expect(await offer).toEqual({ callId, fromUserId: alice.user.id, sdp: "v=0 restart offer" });

      const answer = nextEvent(caller, "signal:answer");
      callee.emit("signal:answer", { callId, toUserId: alice.user.id, sdp: "v=0 restart answer" });
      expect(await answer).toEqual({ callId, fromUserId: bob.user.id, sdp: "v=0 restart answer" });

      const candidate = { candidate: "candidate:1 1 udp 2122260223 192.0.2.1 54400 typ host", sdpMid: "0", sdpMLineIndex: 0 };
      const ice = nextEvent(callee, "signal:ice-candidate");
      caller.emit("signal:ice-candidate", { callId, toUserId: bob.user.id, candidate });
      expect(await ice).toEqual({ callId, fromUserId: alice.user.id, candidate });

      // call:ended tells the other side, and the history keeps the times.
      const ended = nextEvent(callee, "call:ended");
      await request(testApp)
        .post(`/api/calls/${callId}/status`)
        .set(bearer(alice.tokens.accessToken))
        .send({ status: "ENDED" })
        .expect(200);
      expect(await ended).toMatchObject({ callId, fromUserId: alice.user.id, status: "ENDED" });

      const history = await request(testApp).get("/api/calls/history").set(bearer(bob.tokens.accessToken)).expect(200);
      expect(history.body[0]).toMatchObject({ id: callId, status: "ENDED", direction: "incoming" });
      expect(history.body[0].startedAt).toBeTruthy();
      expect(history.body[0].endedAt).toBeTruthy();

      // A finished call no longer relays anything.
      const late = nextEvent(callee, "signal:ice-candidate");
      caller.emit("signal:ice-candidate", { callId, toUserId: bob.user.id, candidate });
      expect(await late).toBeNull();
    });

    it("refuses signaling from people outside the call and malformed signals", async () => {
      const { alice, bob, eve } = await threeUsers();
      const caller = await rt.open(alice.tokens.accessToken);
      const callee = await rt.open(bob.tokens.accessToken);
      const outsider = await rt.open(eve.tokens.accessToken);
      const callId = (await startCall(alice.tokens.accessToken, bob.user.id)).body.id as string;

      const attempts: [Socket, string, unknown, string][] = [
        [outsider, "signal:offer", { callId, toUserId: bob.user.id, sdp: "v=0 injected offer" }, "signal:offer"],
        [outsider, "signal:answer", { callId, toUserId: bob.user.id, sdp: "v=0 injected answer" }, "signal:answer"],
        [outsider, "signal:ice-candidate", { callId, toUserId: bob.user.id, candidate: { candidate: "candidate:x" } }, "signal:ice-candidate"],
        [outsider, "call:signal", { callId, toUserId: bob.user.id, type: "ringing" }, "call:signal"],
        [outsider, "call:end", { callId, toUserId: bob.user.id }, "call:ended"],
        // Participants, but the call id is made up.
        [caller, "signal:offer", { callId: UNKNOWN_ID, toUserId: bob.user.id, sdp: "v=0 offer" }, "signal:offer"],
        // Participants, but the payload is malformed.
        [caller, "signal:ice-candidate", { callId, toUserId: bob.user.id, candidate: { sdpMLineIndex: "zero" } }, "signal:ice-candidate"],
        [caller, "signal:offer", { callId, toUserId: bob.user.id, sdp: "x".repeat(20001) }, "signal:offer"],
        [caller, "call:signal", { callId, toUserId: bob.user.id, type: "accept-for-me" }, "call:signal"],
      ];

      for (const [socket, event, payload, expectedEvent] of attempts) {
        const received = nextEvent(callee, expectedEvent, 600);
        socket.emit(event, payload);
        expect(await received).toBeNull();
      }
      expect(await statusOf(callId)).toBe("INITIATED");
    });
  });
});
