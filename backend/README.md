## PrivCom Backend

### Prerequisites

- Node.js 20 or newer, and npm.
- PostgreSQL 17. The root README has a one-line `docker run` command that starts it on port 5434.

### Install and run

```bash
cp .env.example .env
cp .env.test.example .env.test
```

Fill in the database password and a `JWT_SECRET` (at least 32 characters) in both files. Then:

```bash
npm ci
npx prisma migrate deploy
npm run dev
```

The HTTP server listens on `PORT` (default `4000`). The health check at `http://localhost:4000/api/health` reports an error if the database is down or not migrated.

### Testing

Integration tests run against `privcom_test`, a separate database in the same server. Each test file wipes it, so files run one at a time. `docs/TESTING.md` says what each test file covers.

```bash
npx dotenv -e .env.test -- npx prisma migrate deploy
npx dotenv -e .env.test -- vitest run --maxWorkers=1 --fileParallelism=false
```

`npm test` does the same after resetting the test database with `prisma migrate reset`.

`node_modules` holds platform-specific binaries (the Prisma engine, esbuild). After moving the project between Windows and Linux, delete `node_modules` and run `npm ci` again.

### Socket.IO Authentication

All WebSocket clients must present a valid access token when connecting. Supported handshake options:

- `io("http://localhost:4000", { auth: { token: "<access-token>" } })`
- `io("http://localhost:4000", { extraHeaders: { Authorization: "Bearer <token>" } })`

Tokens in the URL query string are refused, because URLs end up in logs. The server also refuses a token whose session was logged out. When the token expires, the server sends `session:expired` and disconnects the socket, and the client reconnects with a fresh token.

Authenticated sockets join a room named after their `userId` (`JWT.sub`). These are the events named in the project proposal:

| Event | Direction | Payload | Notes |
| --- | --- | --- | --- |
| `message:encrypted` | client → server, with acknowledgement | `{ recipientId, ciphertext, messageType?, ratchetHeader?, metadata? }` | Sends an encrypted message. Same validation as `POST /api/messages`. The callback gets `{ ok: true, message }` or `{ ok: false, error }`. 30 per 10 seconds per socket. |
| `message:stored` | server → client | `{ messageId, senderId, ciphertext, messageType, ratchetHeader, sentAt, metadata }` | Delivers a stored message to the recipient, whether it was sent over the socket or REST. |
| `message:ack` | server → client | `{ messageId, status, timestamp }` | Tells the sender a message was delivered or read. |
| `message:resend-request` | server → client | `{ fromUserId, messageIds }` | A contact's new device couldn't decrypt these messages. The sender's browser sends them again once it has accepted the new key. |
| `call:incoming` | server → client | `{ callId, fromUserId, offerSdp }` | Sent to the callee when `POST /api/calls/start` creates a call. |
| `call:signal` | both ways | `{ callId, toUserId, type: "ringing" }` | Call management. The callee's device reports it is ringing; the call moves from INITIATED to RINGING. Only the callee can send it. |
| `call:answered` | server → client | `{ callId, fromUserId, answerSdp }` | Sent to the caller when the callee answers. |
| `call:ended` | server → client | `{ callId, fromUserId, status?, reason? }` | Sent when the other side ends, declines or fails the call. |
| `call:end` | client → server | `{ callId, toUserId, reason? }` | Ends a call over the socket. The web client uses the REST status update instead, which also records the end time. |
| `signal:offer`, `signal:answer` | both ways | `{ callId, toUserId, sdp }` | WebRTC renegotiation during a live call. The client uses them for an ICE restart when the connection drops (for example a phone moving from Wi-Fi to mobile data). The first offer and answer go through REST so they are stored with the call. |
| `signal:ice-candidate` | both ways | `{ callId, toUserId, candidate }` | ICE candidates found after the offer or answer was sent. |
| `session:expired` | server → client | | The access token expired. The socket is closed right after. |

All `signal:*`, `call:signal` and `call:end` events are relayed only between the two people in a live call, are validated with Zod, and are limited to 60 per 10 seconds per socket. Frames over 100 KiB close the connection.

If authentication fails, the socket connection is refused. Use the REST `/api/auth/login` or `/api/auth/register` endpoints to obtain the token before connecting.

### Key endpoints

| Endpoint | Purpose |
| --- | --- |
| `POST /api/keys/register` | Publish the identity key, signed pre-key and one-time pre-keys. |
| `POST /api/keys/prekeys` | Add more one-time pre-keys when the pool runs low. |
| `GET /api/keys/status` | What the server holds for the caller, so the client only re-publishes when needed. |
| `GET /api/keys/identity/:userId` | A contact's current identity key, without claiming a pre-key. Clients check it before sending, to notice a new device. |
| `POST /api/messages/resend-requests` | `{ messageIds, identityKeyPublic }`. Asks senders to resend messages this device couldn't decrypt. Accepted only from the account's current device, for messages sent after its keys were published, once per message. |
| `GET /api/keys/bundle/:userId` | Fetch a contact's bundle. Claims one one-time pre-key atomically. Limited to 30 requests per 15 minutes per user. |

### Security Defaults

- Helmet and a global rate limit (300 requests per 15 minutes per IP) guard the Express app (`src/app.ts`).
- Login allows 5 failed attempts per IP and email per 15 minutes. Sign-up allows 20 per IP per hour.
- Refresh tokens are stored as SHA-256 hashes and rotated on every use. Logging out revokes the session, and access tokens from that session stop working at once.
- Unknown emails take as long to reject as wrong passwords, so login timing doesn't reveal who has an account.
- Errors return a generic message. Details go to the server log only.
- `CLIENT_ORIGIN` is required in production and can't be `*`. Separate several origins with commas.
- `trust proxy` is set from `TRUST_PROXY` (default `1`), the number of proxies in front of the server. Rate limits use the client IP found that way. `scripts/tunnel.sh` sets it to `2`.
