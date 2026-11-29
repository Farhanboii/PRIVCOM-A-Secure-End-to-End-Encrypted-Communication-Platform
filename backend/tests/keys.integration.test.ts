import request from "supertest";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";
import { registerUser } from "./helpers/auth";

const sampleBundle = {
  deviceLabel: "browser",
  registrationId: 12345,
  identityKeyPublic: "identity-public-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  signedPreKeyPublic: "signed-pre-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  signedPreKeySignature: "signed-pre-key-sig-aaaaaaaaaaaaaaaaaaaaaaaaaa",
  oneTimePreKeys: [
    { keyId: 1, publicKey: "otk-1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    { keyId: 2, publicKey: "otk-2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
  ],
};

describe("Key management integration", () => {
  beforeEach(async () => {
    await resetDatabaseState();
  });

  afterAll(async () => {
    await shutdownTestResources();
  });

  it("allows an authenticated user to register a key bundle", async () => {
    const { user, tokens } = await registerUser();
    const res = await request(testApp)
      .post("/api/keys/register")
      .set("Authorization", `Bearer ${tokens.accessToken}`)
      .send(sampleBundle)
      .expect(201);

    expect(res.body.userId).toEqual(user.id);
    expect(res.body.oneTimePreKeys).toHaveLength(2);
  });

  it("allows another user to consume a bundle", async () => {
    const owner = await registerUser({ email: "bundle-owner@example.com", username: "bundleowner" });
    await request(testApp)
      .post("/api/keys/register")
      .set("Authorization", `Bearer ${owner.tokens.accessToken}`)
      .send(sampleBundle)
      .expect(201);

    const requester = await registerUser({ email: "requester@example.com", username: "requester" });

    const firstRes = await request(testApp)
      .get(`/api/keys/bundle/${owner.user.id}`)
      .set("Authorization", `Bearer ${requester.tokens.accessToken}`)
      .expect(200);

    expect(firstRes.body.oneTimePreKey).toBeTruthy();
    expect(firstRes.body.userId).toEqual(owner.user.id);

    const secondRes = await request(testApp)
      .get(`/api/keys/bundle/${owner.user.id}`)
      .set("Authorization", `Bearer ${requester.tokens.accessToken}`)
      .expect(200);

    expect(secondRes.body.oneTimePreKey).toBeTruthy();
    expect(secondRes.body.oneTimePreKey.keyId).not.toEqual(firstRes.body.oneTimePreKey.keyId);

    const thirdRes = await request(testApp)
      .get(`/api/keys/bundle/${owner.user.id}`)
      .set("Authorization", `Bearer ${requester.tokens.accessToken}`)
      .expect(200);

    expect(thirdRes.body.oneTimePreKey).toBeNull();
  });
});
