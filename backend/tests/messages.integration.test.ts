import request from "supertest";
import { MessageType } from "@prisma/client";
import { registerUser } from "./helpers/auth";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";

describe("Messaging integration", () => {
  beforeEach(async () => {
    await resetDatabaseState();
  });

  afterAll(async () => {
    await shutdownTestResources();
  });

  it("stores an encrypted message and retrieves conversation", async () => {
    const sender = await registerUser({ email: "sender@example.com", username: "sender" });
    const recipient = await registerUser({ email: "recipient@example.com", username: "recipient" });

    const messagePayload = {
      recipientId: recipient.user.id,
      ciphertext: "ciphertext",
      messageType: MessageType.TEXT,
      ratchetHeader: { counter: 1 },
      metadata: { device: "browser" },
    };

    const sendRes = await request(testApp)
      .post("/api/messages")
      .set("Authorization", `Bearer ${sender.tokens.accessToken}`)
      .send(messagePayload)
      .expect(201);

    const conversationRes = await request(testApp)
      .get(`/api/messages/conversation/${sender.user.id}`)
      .set("Authorization", `Bearer ${recipient.tokens.accessToken}`);
    expect(conversationRes.status).toBe(200);

    expect(conversationRes.body).toHaveLength(1);
    expect(conversationRes.body[0].ciphertext).toEqual(messagePayload.ciphertext);

    const ackRes = await request(testApp)
      .post(`/api/messages/${sendRes.body.id}/ack`)
      .set("Authorization", `Bearer ${recipient.tokens.accessToken}`)
      .send({ status: "delivered" })
      .expect(200);

    expect(ackRes.body.deliveredAt).toBeTruthy();
  });

  it("prevents unauthorized message submission", async () => {
    const recipient = await registerUser({ email: "receiver2@example.com", username: "receiver2" });
    await request(testApp)
      .post("/api/messages")
      .send({
        recipientId: recipient.user.id,
        ciphertext: "fail",
        messageType: MessageType.TEXT,
      })
      .expect(401);
  });
});
