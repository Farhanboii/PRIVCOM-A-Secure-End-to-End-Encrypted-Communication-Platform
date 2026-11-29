// Server-side timings for docs/SECURITY_ANALYSIS.md, measured against a local
// backend (127.0.0.1:4000).
// Usage: node scripts/perf/latency.mjs <credsFile>
//   credsFile: lines ALICE=<email>, BOB=<email>, PW=<password> for two test
//              accounts (keep it outside the repo; it is read, never printed).
// Stores ~70 junk messages from ALICE to BOB and deletes nothing itself; remove
// them afterwards (their ciphertext starts with "perf-").
// Stays under the global limit of 300 requests per 15 minutes.
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const backendDir = fileURLToPath(new URL("../../backend", import.meta.url));
const { io } = createRequire(`${backendDir}/package.json`)("socket.io-client");
const BASE = "http://127.0.0.1:4000";
const creds = Object.fromEntries(
  fs.readFileSync(process.argv[2], "utf8").split("\n").filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);

const call = (method, path, token, body) =>
  fetch(BASE + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));

const time = async (fn) => {
  const start = performance.now();
  await fn();
  return performance.now() - start;
};

const stats = (name, samples) => {
  const s = [...samples].sort((a, b) => a - b);
  const pick = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { name, n: s.length, median: pick(0.5).toFixed(1), p95: pick(0.95).toFixed(1), max: s[s.length - 1].toFixed(1) };
};

const results = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Login is slow on purpose: bcrypt with cost 12.
const loginTimes = [];
let alice;
for (let i = 0; i < 3; i++) {
  loginTimes.push(await time(async () => {
    alice = (await call("POST", "/api/auth/login", null, { email: creds.ALICE, password: creds.PW })).json;
  }));
}
results.push(stats("Login (bcrypt cost 12)", loginTimes));
const bob = (await call("POST", "/api/auth/login", null, { email: creds.BOB, password: creds.PW })).json;
const a = alice.tokens.accessToken;
const bobId = bob.user.id;

const wrong = [];
for (let i = 0; i < 2; i++) {
  wrong.push(await time(() => call("POST", "/api/auth/login", null, { email: `nobody-${Date.now()}-${i}@example.test`, password: "wrong-password-aaaa" })));
}
results.push(stats("Login with an unknown email (same bcrypt work)", wrong));

const ciphertext = `perf-${"x".repeat(250)}`; // about the size of a short Signal message
const sendTimes = [];
for (let i = 0; i < 30; i++) sendTimes.push(await time(() => call("POST", "/api/messages", a, { recipientId: bobId, ciphertext })));
results.push(stats("Send a message over REST (validate, store, push)", sendTimes));

const convTimes = [];
for (let i = 0; i < 15; i++) convTimes.push(await time(() => call("GET", `/api/messages/conversation/${bobId}`, a)));
results.push(stats("Load a conversation (50 messages)", convTimes));

const idTimes = [];
for (let i = 0; i < 15; i++) idTimes.push(await time(() => call("GET", `/api/keys/identity/${bobId}`, a)));
results.push(stats("Look up a contact's identity key", idTimes));

// Socket: Alice sends with message:encrypted, Bob receives message:stored.
const open = (token) =>
  new Promise((resolve, reject) => {
    const s = io(BASE, { auth: { token }, transports: ["websocket"], reconnection: false, forceNew: true });
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
const aliceSocket = await open(a);
const bobSocket = await open(bob.tokens.accessToken);
const ackTimes = [];
const deliveryTimes = [];
for (let i = 0; i < 40; i++) {
  const start = performance.now();
  const delivered = new Promise((resolve) => bobSocket.once("message:stored", () => resolve(performance.now() - start)));
  const ack = await aliceSocket.timeout(5000).emitWithAck("message:encrypted", { recipientId: bobId, ciphertext });
  if (!ack.ok) throw new Error(ack.error);
  ackTimes.push(performance.now() - start);
  deliveryTimes.push(await delivered);
  await sleep(350); // stays under the 30 events per 10 s socket budget
}
results.push(stats("Socket: send until the sender's acknowledgement", ackTimes));
results.push(stats("Socket: send until the recipient receives it", deliveryTimes));
aliceSocket.close();
bobSocket.close();

console.log("| Operation | Samples | Median (ms) | p95 (ms) | Max (ms) |");
console.log("| --- | --- | --- | --- | --- |");
for (const r of results) console.log(`| ${r.name} | ${r.n} | ${r.median} | ${r.p95} | ${r.max} |`);
process.exit(0);
