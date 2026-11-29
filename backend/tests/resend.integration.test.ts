import request from "supertest";
import { prisma } from "../src/config/prisma";
import { registerUser } from "./helpers/auth";
import { nextEvent, startRealtimeServer } from "./helpers/realtime";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const bundle = (identityKeyPublic: string) => ({
  registrationId: 9,
  identityKeyPublic,
  signedPreKeyPublic: "signed-pre-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  signedPreKeySignature: "signed-pre-key-sig-aaaaaaaaaaaaaaaaaaaaaaaaaa",
  signedPreKeyId: 1,
  oneTimePreKeys: [{ keyId: 1, publicKey: "otk-1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }],
});

const publish = (token: string, identityKeyPublic: string) =>
  request(testApp).post("/api/keys/register").set(auth(token)).send(bundle(identityKeyPublic)).expect(201);

const send = (token: string, recipientId: string, metadata?: Record<string, unknown>) =>
  request(testApp)
    .post("/api/messages")
    .set(auth(token))
    .send({ recipientId, ciphertext: "ciphertext", ...(metadata ? { metadata } : {}) });

const BOB_OLD = "bob-old-identity-aaaaaaaaaaaaaaaaaaaaaaaaaa";
const BOB_NEW = "bob-new-identity-aaaaaaaaaaaaaaaaaaaaaaaaaa";

// Sent from the device holding identityKeyPublic (Bob's new device by default).
const requestResends = (token: string, messageIds: string[], identityKeyPublic = BOB_NEW) =>
  request(testApp).post("/api/messages/resend-requests").set(auth(token)).send({ messageIds, identityKeyPublic });

// A contact switches to a new device. Messages encrypted for the old device in
// the meantime can be sent again, once, to the new one.
describe("Device change recovery", () => {
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;

  beforeEach(async () => {
    await resetDatabaseState();
    alice = await registerUser();
    bob = await registerUser();
    await publish(alice.tokens.accessToken, "alice-identity-aaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    await publish(bob.tokens.accessToken, BOB_OLD);
  });

  afterAll(async () => {
    await shutdownTestResources();
  });

  it("returns a contact's current identity key without claiming a pre-key", async () => {
    const before = await request(testApp)
      .get(`/api/keys/identity/${bob.user.id}`)
      .set(auth(alice.tokens.accessToken))
      .expect(200);
    expect(before.body.identityKeyPublic).toBe(BOB_OLD);

    await publish(bob.tokens.accessToken, BOB_NEW);
    const after = await request(testApp)
      .get(`/api/keys/identity/${bob.user.id}`)
      .set(auth(alice.tokens.accessToken))
      .expect(200);
    expect(after.body.identityKeyPublic).toBe(BOB_NEW);
    expect(await prisma.oneTimePreKey.count({ where: { consumed: true } })).toBe(0);

    await request(testApp).get(`/api/keys/identity/${bob.user.id}`).expect(401);
    const stranger = await registerUser();
    await request(testApp)
      .get(`/api/keys/identity/${stranger.user.id}`)
      .set(auth(alice.tokens.accessToken))
      .expect(404);
  });

  it("accepts resend requests only for messages sent after the recipient's new keys", async () => {
    const old = (await send(alice.tokens.accessToken, bob.user.id).expect(201)).body.id as string;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await publish(bob.tokens.accessToken, BOB_NEW);
    const gap = (await send(alice.tokens.accessToken, bob.user.id).expect(201)).body.id as string;

    const res = await requestResends(bob.tokens.accessToken, [old, gap]).expect(200);
    // History from before the switch is not resent.
    expect(res.body.accepted).toEqual([gap]);
    // A second request for the same message is ignored.
    expect((await requestResends(bob.tokens.accessToken, [gap]).expect(200)).body.accepted).toEqual([]);
  });

  it("ignores requests from the recipient's older devices, and resends each message once", async () => {
    await publish(bob.tokens.accessToken, BOB_NEW);
    const id = (await send(alice.tokens.accessToken, bob.user.id).expect(201)).body.id as string;

    // Bob's old device is still signed in. It can't read the message either, but
    // it isn't the device the message should go to.
    expect((await requestResends(bob.tokens.accessToken, [id], BOB_OLD).expect(200)).body.accepted).toEqual([]);
    expect((await requestResends(bob.tokens.accessToken, [id]).expect(200)).body.accepted).toEqual([id]);

    await send(alice.tokens.accessToken, bob.user.id, { resendOf: id }).expect(201);
    // Answered: asking again for the same message gets nothing.
    expect((await requestResends(bob.tokens.accessToken, [id]).expect(200)).body.accepted).toEqual([]);
  });

  it("lets only the recipient request a resend", async () => {
    await publish(bob.tokens.accessToken, BOB_NEW);
    const id = (await send(alice.tokens.accessToken, bob.user.id).expect(201)).body.id as string;
    const mallory = await registerUser();
    await publish(mallory.tokens.accessToken, "mallory-identity-aaaaaaaaaaaaaaaaaaaaaaaaaa");

    expect((await requestResends(alice.tokens.accessToken, [id], "alice-identity-aaaaaaaaaaaaaaaaaaaaaaaaaaaa").expect(200)).body.accepted).toEqual([]);
    expect((await requestResends(mallory.tokens.accessToken, [id], "mallory-identity-aaaaaaaaaaaaaaaaaaaaaaaaaa").expect(200)).body.accepted).toEqual([]);
    await requestResends(mallory.tokens.accessToken, ["not-an-id"]).expect(422);
    await requestResends(mallory.tokens.accessToken, []).expect(422);
    await request(testApp).post("/api/messages/resend-requests").send({ messageIds: [id] }).expect(401);
  });

  it("tells the sender over the socket, accepts one resend, then refuses more", async () => {
    const realtime = await startRealtimeServer();
    try {
      const aliceSocket = await realtime.open(alice.tokens.accessToken);
      await publish(bob.tokens.accessToken, BOB_NEW);
      const id = (await send(alice.tokens.accessToken, bob.user.id).expect(201)).body.id as string;

      const notice = nextEvent(aliceSocket, "message:resend-request");
      await requestResends(bob.tokens.accessToken, [id]).expect(200);
      expect(await notice).toEqual({ fromUserId: bob.user.id, messageIds: [id] });

      const conversation = await request(testApp)
        .get(`/api/messages/conversation/${bob.user.id}`)
        .set(auth(alice.tokens.accessToken))
        .expect(200);
      expect(conversation.body.find((m: { id: string }) => m.id === id).resendRequestedAt).not.toBeNull();

      const resent = await send(alice.tokens.accessToken, bob.user.id, { resendOf: id }).expect(201);
      expect(resent.body.metadata).toEqual({ resendOf: id });
      expect((await prisma.message.findUnique({ where: { id } }))?.resendRequestedAt).toBeNull();

      // The request was answered once. A second resend is refused.
      await send(alice.tokens.accessToken, bob.user.id, { resendOf: id }).expect(400);
      // A resent message can't be requested again.
      expect((await requestResends(bob.tokens.accessToken, [resent.body.id]).expect(200)).body.accepted).toEqual([]);
    } finally {
      await realtime.stop();
    }
  });

  it("refuses resends nobody asked for, or from someone else", async () => {
    await publish(bob.tokens.accessToken, BOB_NEW);
    const id = (await send(alice.tokens.accessToken, bob.user.id).expect(201)).body.id as string;

    // Not requested yet.
    await send(alice.tokens.accessToken, bob.user.id, { resendOf: id }).expect(400);
    await requestResends(bob.tokens.accessToken, [id]).expect(200);

    // Another user can't answer it, and it can't be sent to someone else.
    const mallory = await registerUser();
    await send(mallory.tokens.accessToken, bob.user.id, { resendOf: id }).expect(400);
    await send(alice.tokens.accessToken, mallory.user.id, { resendOf: id }).expect(400);
    await send(alice.tokens.accessToken, bob.user.id, { resendOf: "garbage" }).expect(400);
    // Nothing was stored by the refused attempts.
    expect(await prisma.message.count()).toBe(1);
  });
});
