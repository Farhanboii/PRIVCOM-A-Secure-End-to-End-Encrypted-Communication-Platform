## Testing

Phase 7 of the proposal asks for unit and integration tests, tests of unauthorized access, invalid payloads and real-time communication, and a review of deployment security. This file says which tests cover each part, how to run them, and what to check by hand.

### Running the tests

Backend integration tests run against the `privcom_test` database, set in `backend/.env.test`. Each file resets the schema, so files run one at a time.

```bash
cd backend
npm test
```

`npm test` first resets the test database with `prisma migrate reset`. If that step is blocked or the database is already migrated, run the suite directly:

```bash
cd backend
npx prisma migrate deploy
npx dotenv -e .env.test -- vitest run --maxWorkers=1 --fileParallelism=false
```

Frontend unit tests run in Node and need no browser or server:

```bash
cd frontend
npm test
```

Last run on 2026-11-29: backend 10 files, 111 tests passed. Frontend 6 files, 29 tests passed. The results of the hands-on security tests are in `docs/SECURITY_TEST_REPORT.md`.

### What each part of phase 7 maps to

| Proposal item | Tests |
| --- | --- |
| Unit tests | `frontend/src/crypto/endToEnd.test.ts`, `fingerprint.test.ts`, `signalStore.test.ts`, `deviceChange.test.ts`, `resend.test.ts`, `keyManager.test.ts` |
| Integration tests | `backend/tests/auth`, `keys`, `messages`, `security`, `resend` (`*.integration.test.ts`) |
| Unauthorized access | `backend/tests/access-control.integration.test.ts`, `sockets.integration.test.ts` |
| Invalid payloads | `backend/tests/validation.integration.test.ts`, invalid socket payloads in `realtime.integration.test.ts` |
| Real-time communication | `backend/tests/realtime.integration.test.ts` |
| Deployment security review | `backend/tests/deployment.integration.test.ts`, plus the review section below |

#### Unit tests (frontend crypto)

These run the real Signal library between two simulated devices.

- `endToEnd.test.ts`: a message round trip, a new message key for every message, tampered ciphertext refused, a replayed message refused, a third device can't decrypt, a changed identity key refused, and the ratchet header read from the ciphertext (counters on the first message, then a new ratchet key after each reply).
- `fingerprint.test.ts`: both sides compute the same 60-digit safety number, it changes when either key changes, and it matches the library's reference generator.
- `signalStore.test.ts`: trust on first use, a changed key kept as pending until the user approves it, and keys surviving a reload.
- `deviceChange.test.ts`: a contact moves to a new device. A message encrypted for the old device can't be read by the new one. The key the server reports is held as pending until accepted. After accepting, the old session is dropped and a resent message reaches the new device, while the old device is cut off.
- `resend.test.ts`: the recipient asks only for messages it received and couldn't decrypt, once. The sender waits while a key change is pending, then re-encrypts its local copy linked to the original. Each side sees one copy.
- `keyManager.test.ts`: every caller gets the same key store, even on a new device's first login. (Two stores used to split the keys between them, so the first incoming message on a new device failed.)

#### Integration tests (backend API)

- `auth`: register, login, case-insensitive email, wrong password, token refresh.
- `keys`: publishing a key bundle and another user fetching it.
- `messages`: storing ciphertext and reading a conversation.
- `resend`: the identity lookup claims no pre-key. Resend requests are accepted only from the recipient's current device, only for messages sent after its keys were published, and once per message. Resends nobody asked for, or from someone else, are refused and store nothing. The sender is told over the socket.
- `security`: refresh tokens stored only as hashes and rotated, logout ending the session, login lockout, no parser details in errors, one-time pre-keys never handed out twice, bundle fetch rate limits, only the recipient can acknowledge a message, attachment keys refused, and only the two people in a call can change it.

#### Unauthorized access

- `access-control`: all 15 protected routes return 401 without a token. Forged tokens are refused: `alg: none`, wrong secret, edited payload, expired, HS512, missing or unknown session, a refresh token used as an access token, garbage, wrong scheme. One user can't read another's conversation, acknowledge their messages, or see their call records. User search returns only public fields. Passwords are stored as bcrypt hashes.
- `sockets`: a socket without a token, with a token in the URL, or with a logged-out session is refused. A socket is closed when its token expires.

#### Invalid payloads

- `validation`: 32 malformed requests across every route (wrong types, missing fields, oversized values, bad IDs, SQL and script strings) each return 422 with only field paths and messages. A body over 1 MB returns 413. Extra fields such as `senderId` or `role` are ignored, and `__proto__` in a body has no effect.
- `realtime`: a malformed `message:encrypted` gets an error acknowledgement and nothing is stored. A frame over 100 KiB closes the socket. Malformed `signal:*` events are dropped.

#### Real-time communication

`realtime` connects real Socket.IO clients to a test server.

- `message:encrypted` stores the message, acknowledges the sender, and pushes `message:stored` only to the recipient. Messages sent over REST are pushed the same way.
- `message:ack` reaches the sender for delivered and read.
- A full call: the call starts as INITIATED, the callee's `call:signal` ringing moves it to RINGING (the caller can't send it), `call:answered` reaches the caller, `signal:offer`, `signal:answer` and `signal:ice-candidate` are relayed both ways, and `call:end` reaches the other side. After the call ends, nothing more is relayed.
- A user outside the call can't send signals into it.

### Manual checks

Automated tests can't use a real microphone or camera, or show what a person sees. Do these with two people on two devices (use `./scripts/tunnel.sh`, see `docs/DEPLOYMENT.md`).

1. **The server only holds ciphertext.** Send a few messages, then look at the database:

   ```bash
   docker exec -it privcom-pg psql -U privcom_admin -d privcom -c 'SELECT "ciphertext", "ratchetHeader" FROM "Message" ORDER BY "sentAt" DESC LIMIT 3;'
   ```

   `ciphertext` is base64 Signal data, not the text you typed. `ratchetHeader` holds only the ratchet key and counters, which Signal already sends unencrypted.

2. **Safety numbers match.** Open "Verify safety number" on both devices. The 60 digits are the same on both. On a new device or after a reinstall, the other person sees a warning and the number changes.

3. **Calls are encrypted.** During a call, open `chrome://webrtc-internals` (or `about:webrtc` in Firefox). The connection shows DTLS and SRTP. Audio and video go between the two devices, not through the server.

4. **Calls on a bad network.** Start a call on Wi-Fi, then switch one phone to mobile data. The caller tries one ICE restart. If it can't reconnect within 10 seconds, the call ends as failed.

5. **Tokens stay out of URLs.** In the browser's network tab, the Socket.IO requests carry no token in the URL.

### Deployment security review

What the deployment does, and where it's checked:

| Area | Setting | Checked by |
| --- | --- | --- |
| Transport | HTTPS through Caddy with automatic certificates (`docker-compose.https.yml`), HSTS | Manual: open `https://DOMAIN` |
| Headers | Helmet: CSP, `X-Content-Type-Options`, frame and referrer rules, no `X-Powered-By` | `deployment` test |
| CORS | Only origins in `CLIENT_ORIGIN`, `*` refused, same rule on Socket.IO | `deployment` test |
| Config | The server won't start with a short `JWT_SECRET`, a missing `CLIENT_ORIGIN` in production, or out-of-range values | `deployment` test (`parseEnv`) |
| Rate limits | Global, login, sign-up and key bundle limits; socket event budgets | `deployment`, `security`, `realtime` tests |
| Tokens | HS256 only, short-lived access tokens tied to a session, rotated refresh tokens stored as hashes | `access-control`, `security` tests |
| Network | Database not published; ports bound to `127.0.0.1` by default; with HTTPS only Caddy is published | `docker-compose.yml`, `docker-compose.https.yml` |
| Containers | Run as the unprivileged `node` user | `Dockerfile`s |
| Secrets | `.env` is git-ignored; `.env.example` holds no real values | Manual: `git status` before each commit |
| Dependencies | `npm audit` in both apps | Manual, before each release. Three known advisories in the Prisma CLI are accepted (see `docs/DEPLOYMENT.md`) |

Known limits:

- Only a public STUN server is configured. Calls between some networks (for example strict mobile carriers) may connect but carry no media.
- Anyone who can reach the app can create an account. There is no invite or email check.
