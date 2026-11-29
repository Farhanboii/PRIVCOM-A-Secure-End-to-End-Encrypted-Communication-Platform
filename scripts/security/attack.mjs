// Hands-on attack checks against the local PrivCom backend (127.0.0.1:4000 only).
// Usage: node attack.mjs <credsFile> <foreignMessageId> <foreignCallId>
//   credsFile: lines ALICE=<email>, BOB=<email>, PW=<password> for two test
//              accounts (keep it outside the repo; it is read, never printed).
//   foreignMessageId / foreignCallId: a message and a call between two OTHER users.
// It stores a few junk messages from ALICE to BOB; delete them afterwards.
import fs from "node:fs";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const [credsFile, foreignMessageId, foreignCallId] = process.argv.slice(2);
const backendDir = fileURLToPath(new URL("../../backend", import.meta.url));
const require = createRequire(`${backendDir}/package.json`);
const jwt = require("jsonwebtoken");
const { io } = require("socket.io-client");

const BASE = "http://127.0.0.1:4000";
const creds = Object.fromEntries(
  fs.readFileSync(credsFile, "utf8").split("\n").filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);

const results = [];
const check = (area, attack, expected, got, pass) => results.push({ area, attack, expected, got: String(got), pass });

const call = async (method, path, { token, body, raw, headers = {} } = {}) => {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined || raw !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, json, headers: res.headers };
};

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

// --- a real session to attack from
const login = await call("POST", "/api/auth/login", { body: { email: creds.ALICE, password: creds.PW } });
if (login.status !== 200) throw new Error(`test login failed: ${login.status}`);
const { accessToken, refreshToken } = login.json.tokens;
const aliceId = login.json.user.id;
const [, payloadPart] = accessToken.split(".");
const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString());
const bob = await call("GET", `/api/users/search?email=${encodeURIComponent(creds.BOB)}`, { token: accessToken });
const bobId = bob.json?.id;

// --- tokens
const r0 = await call("GET", "/api/messages/recent");
check("Tokens", "No token", "401", r0.status, r0.status === 401);

const none = `${b64url({ alg: "none", typ: "JWT" })}.${b64url(payload)}.`;
const r1 = await call("GET", "/api/messages/recent", { token: none });
check("Tokens", "alg: none, no signature", "401", r1.status, r1.status === 401);

const edited = `${accessToken.split(".")[0]}.${b64url({ ...payload, sub: bobId })}.${accessToken.split(".")[2]}`;
const r2 = await call("GET", "/api/messages/recent", { token: edited });
check("Tokens", "Payload edited to Bob's id, old signature kept", "401", r2.status, r2.status === 401);

const forged = jwt.sign({ ...payload, sub: bobId }, crypto.randomBytes(48).toString("base64"), { algorithm: "HS256" });
const r3 = await call("GET", "/api/messages/recent", { token: forged });
check("Tokens", "Signed with a guessed secret", "401", r3.status, r3.status === 401);

const r4 = await call("GET", "/api/messages/recent", { token: refreshToken });
check("Tokens", "Refresh token used as access token", "401", r4.status, r4.status === 401);

const rotated = await call("POST", "/api/auth/refresh", { body: { refreshToken } });
const r5 = await call("POST", "/api/auth/refresh", { body: { refreshToken } });
check("Tokens", "Old refresh token replayed after rotation", "401", r5.status, rotated.status === 200 && r5.status === 401);

const fresh = rotated.json.tokens;
const out = await call("POST", "/api/auth/logout", { body: { refreshToken: fresh.refreshToken } });
const r6 = await call("GET", "/api/messages/recent", { token: fresh.accessToken });
check("Tokens", "Access token reused after logout", "401", r6.status, out.status < 300 && r6.status === 401);

// a new live session for the rest
const s2 = (await call("POST", "/api/auth/login", { body: { email: creds.ALICE, password: creds.PW } })).json.tokens.accessToken;

// --- tampering with requests
const t1 = await call("POST", `/api/messages/${foreignMessageId}/ack`, { token: s2, body: { status: "read" } });
check("Tampering", "Mark someone else's message as read", "404", t1.status, t1.status === 404);

const t2 = await call("POST", `/api/calls/${foreignCallId}/status`, { token: s2, body: { status: "ENDED" } });
check("Tampering", "End a call between two other users", "403 or 404", t2.status, t2.status === 403 || t2.status === 404);

const t3 = await call("POST", "/api/messages", {
  token: s2,
  body: { recipientId: bobId, ciphertext: "attack-test", senderId: bobId, readAt: "2020-01-01T00:00:00Z", id: "cl0000000000000000000000" },
});
check(
  "Tampering",
  "Send with senderId, id and readAt set to fake values",
  "stored as Alice, fields ignored",
  t3.json ? `sender=${t3.json.senderId === aliceId ? "Alice" : t3.json.senderId}, readAt=${t3.json.readAt}` : t3.status,
  t3.status === 201 && t3.json.senderId === aliceId && t3.json.readAt === null && t3.json.id !== "cl0000000000000000000000",
);

const t4 = await call("POST", "/api/messages", { token: s2, body: { recipientId: bobId, ciphertext: "x", metadata: { resendOf: foreignMessageId } } });
check("Tampering", "Fake a resend of someone else's message", "400", t4.status, t4.status === 400);

const t5 = await call("POST", "/api/messages/resend-requests", {
  token: s2,
  body: { messageIds: [foreignMessageId, t3.json?.id].filter(Boolean), identityKeyPublic: "x".repeat(44) },
});
check("Tampering", "Request resends of messages not sent to you", "accepted: []", JSON.stringify(t5.json), t5.status === 200 && t5.json.accepted.length === 0);

const t6 = await call("GET", `/api/messages/conversation/${bobId}?limit=100000`, { token: s2 });
check("Input", "Ask for 100000 messages at once", "422", t6.status, t6.status === 422);

const t7 = await call("POST", "/api/messages", { token: s2, raw: '{"recipientId": "' });
check("Input", "Broken JSON", "400, no parser details", `${t7.status} ${JSON.stringify(t7.json)}`, t7.status === 400 && !/Unexpected|position|SyntaxError/.test(JSON.stringify(t7.json)));

const t8 = await call("POST", "/api/messages", { token: s2, raw: JSON.stringify({ recipientId: bobId, ciphertext: "a".repeat(1_200_000) }) });
check("Input", "1.2 MB request body", "413", t8.status, t8.status === 413);

const t9 = await call("GET", "/api/users/search?email=' OR 1=1 --", { token: s2 });
check("Input", "SQL injection in user search", "422", t9.status, t9.status === 422);

const t10 = await call("POST", "/api/messages", { token: s2, raw: JSON.stringify({ recipientId: bobId, ciphertext: "x", __proto__: { isAdmin: true }, constructor: { prototype: { isAdmin: true } } }) });
// Afterwards the server must still answer normally and never echo the injected keys.
const t10b = await call("GET", "/api/auth/me", { token: s2 });
const leaked = /isAdmin/.test(JSON.stringify(t10.json)) || /isAdmin/.test(JSON.stringify(t10b.json));
check("Input", "Prototype pollution (__proto__, constructor) in the body", "ignored, server unaffected", `${t10.status}, /me ${t10b.status}, isAdmin seen: ${leaked}`, t10.status === 201 && t10b.status === 200 && !leaked);

// --- the socket
const sock = await new Promise((resolve) => {
  const s = io(BASE, { transports: ["websocket"], reconnection: false, forceNew: true });
  s.on("connect", () => { s.close(); resolve("connected"); });
  s.on("connect_error", (e) => { s.close(); resolve(`refused: ${e.message}`); });
});
check("Socket", "Connect without a token", "refused", sock, sock.startsWith("refused"));

const sockUrl = await new Promise((resolve) => {
  const s = io(BASE, { transports: ["websocket"], reconnection: false, forceNew: true, query: { token: s2 } });
  s.on("connect", () => { s.close(); resolve("connected"); });
  s.on("connect_error", (e) => { s.close(); resolve(`refused: ${e.message}`); });
});
check("Socket", "Token in the URL instead of the handshake", "refused", sockUrl, sockUrl.startsWith("refused"));

// --- brute force (a throwaway address, so no real account is locked)
const target = `bruteforce-${crypto.randomBytes(3).toString("hex")}@example.test`;
const codes = [];
for (let i = 0; i < 6; i++) codes.push((await call("POST", "/api/auth/login", { body: { email: target, password: `wrong-${i}-aaaaaaaa` } })).status);
check("Brute force", "6 wrong passwords in a row", "first 5 → 401, 6th → 429", codes.join(" "), codes.slice(0, 5).every((c) => c === 401) && codes[5] === 429);

// --- headers
const h = await fetch(`${BASE}/api/health`);
const want = ["content-security-policy", "x-content-type-options", "x-frame-options", "strict-transport-security", "referrer-policy"];
const missing = want.filter((name) => !h.headers.get(name));
check("Headers", "Security headers on responses", "all present, no X-Powered-By", missing.length ? `missing ${missing}` : `all present, X-Powered-By=${h.headers.get("x-powered-by")}`, missing.length === 0 && !h.headers.get("x-powered-by"));

fs.mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
fs.writeFileSync(new URL("./out/attack-results.json", import.meta.url), JSON.stringify(results, null, 2));
for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} | ${r.area} | ${r.attack} | expected ${r.expected} | got ${r.got}`);
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(0);
