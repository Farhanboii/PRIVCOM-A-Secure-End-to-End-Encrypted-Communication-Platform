## Architecture

PrivCom splits the work between the browser and the server, so the server never needs the content of a message:

- **The browser (frontend)** holds the user's private keys, encrypts and decrypts every message, verifies contacts' keys, and runs calls.
- **The server (backend)** authenticates users, hands out public keys, stores ciphertext, and relays messages and call setup in real time.
- **PostgreSQL** stores accounts, sessions, public keys, ciphertext, delivery receipts and call history.
- **WebRTC** carries audio and video directly between the two browsers, encrypted with DTLS-SRTP.

### Components

```mermaid
flowchart LR
  subgraph A["Alice's browser"]
    UIA["React UI"] --> CA["Signal crypto<br/>(libsignal)"]
    CA --> KA[("Private keys<br/>localStorage + IndexedDB")]
  end
  subgraph S["PrivCom server"]
    API["Express REST API<br/>/api/*"]
    WS["Socket.IO<br/>real-time events"]
    DB[("PostgreSQL<br/>ciphertext, public keys")]
    API --> DB
    WS --> DB
  end
  subgraph B["Bob's browser"]
    UIB["React UI"] --> CB["Signal crypto"]
    CB --> KB[("Private keys")]
  end
  CA -- "HTTPS: login, public keys,<br/>ciphertext" --> API
  CA -- "WSS: message:encrypted,<br/>call signals" --> WS
  WS -- "message:stored, call:incoming" --> CB
  UIA <-. "WebRTC audio/video<br/>DTLS-SRTP, peer to peer" .-> UIB
```

### Backend

Node.js with TypeScript, Express 5, Prisma 6 and Socket.IO 4. The code follows routes, then controllers, then services:

| Folder | Role |
| --- | --- |
| `src/routes` | URL to handler mapping. Every route except login, sign-up, refresh, logout and health requires a valid access token. |
| `src/schemas` | Zod schemas. Every body, URL parameter and query is validated before a handler runs. |
| `src/controllers` | Read the request, call a service, write the response. |
| `src/services` | Business rules and database access: `auth`, `key`, `message`, `call`. |
| `src/sockets` | Socket.IO: the authenticated handshake, message delivery, call signalling, per-socket rate limits. |
| `src/middlewares` | `authenticate` (JWT and a live session), `validate` (Zod), rate limiters, the error handler. |
| `src/config` | Environment validation (the server refuses to start with unsafe settings) and the Prisma client. |

Request handling, in order:

1. Helmet security headers.
2. A global rate limit (300 requests per 15 minutes per IP).
3. CORS (only the origins in `CLIENT_ORIGIN`).
4. A 1 MB JSON body limit.
5. Route-specific limiters, then authentication, then validation.
6. The controller.

Errors return a short generic message; details go to the server log only.

### Frontend

React 19 with TypeScript and Vite.

| Folder | Role |
| --- | --- |
| `src/crypto` | All cryptography. `keyManager` creates and publishes keys, `signalStore` keeps Signal state and the trust rules, `sessionManager` encrypts and decrypts, `fingerprint` computes safety numbers, `resend` recovers messages after a device change, `ratchetHeader` reads the public header out of a Signal message. |
| `src/api` | REST and Socket.IO clients. Only ciphertext and public keys are sent. |
| `src/storage` | IndexedDB: the identity key pair, the published bundle record, and decrypted messages (each message can be decrypted only once). |
| `src/context` | Sign-in state, token refresh, key publishing after sign-in. |
| `src/components`, `src/pages` | The UI: contacts, chat, safety numbers, key-change warning, calls. |

### Encryption design

PrivCom uses the Signal protocol through `libsignal-protocol-typescript`.

**Keys.** Each browser creates its own keys on first sign-in. The private halves never leave it.

| Key | Lifetime | Published to the server |
| --- | --- | --- |
| Identity key pair (Curve25519) | One per device, permanent | Public half |
| Signed pre-key | Replaced on each full upload, signed by the identity key | Public half and signature |
| One-time pre-keys | Used once each, uploaded in batches of 20, topped up below 10 | Public halves |

**Starting a conversation (X3DH).** Alice fetches Bob's bundle (`GET /api/keys/bundle/:userId`). The server hands out one unused one-time pre-key per request, inside a `FOR UPDATE SKIP LOCKED` transaction, so two people never get the same one. Alice combines her keys with Bob's to derive a shared secret, even though Bob is offline. Her first message is a PreKeyWhisper message (type 3), which lets Bob derive the same secret.

**Every message after that (Double Ratchet).** Each message is encrypted with a new key, which is deleted after use (forward secrecy). Every reply adds a new Diffie-Hellman exchange, so a stolen key stops working after the next reply (post-compromise security). Messages are authenticated, so tampering and replays are rejected.

**What the server stores for a message:**

```json
{
  "ciphertext": "{\"type\":1,\"body\":\"MwohBYrdWICCZo30Judgl8aQRh...\"}",
  "ratchetHeader": { "protocol": "signal", "messageType": "whisper", "ratchetKey": "BYrdWICC...", "counter": 0, "previousCounter": 0 },
  "senderId": "...", "recipientId": "...", "sentAt": "...", "deliveredAt": "...", "readAt": "..."
}
```

The ratchet header is copied out of the ciphertext, where Signal already keeps it unencrypted. Storing it separately tells the server nothing new.

**Verifying contacts.**

- Trust on first use: the first identity key seen for a contact is trusted. A different key later is held as pending, sending stops, and the user sees a warning.
- Before sending, the browser also asks the server for the contact's current key (`GET /api/keys/identity/:userId`), so a new device is noticed before anything is encrypted for the old one.
- Both people can compare a 60-digit safety number (computed from both identity keys with 5200 rounds of SHA-512). If the numbers match, no one swapped keys in between.

**Changing devices.** Messages encrypted for a device that was replaced can't be decrypted by the new one:

1. The new device asks the senders to send those messages again (`POST /api/messages/resend-requests`).
2. Each sender's browser waits until its user has accepted the new key.
3. It then encrypts its own stored copy for the new device and sends it.

The server allows this only for the account's current device, only for messages sent after that device published its keys, and once per message. History from before the switch stays on the old device.

### Authentication and sessions

- Passwords are hashed with bcrypt (cost 12). Logging in with an unknown email runs the same bcrypt work, so the response time doesn't reveal which emails have accounts.
- Logging in creates a session row and returns two tokens:
  - an access token: a JWT signed with HS256, valid 15 minutes, carrying the session id;
  - a refresh token: random, valid 30 days, stored only as a SHA-256 hash.
- Every request checks that the access token's session is still live, so logging out ends access at once.
- Each refresh replaces the refresh token. An old one is refused.
- The Socket.IO handshake needs a valid access token in the `auth` payload or the `Authorization` header (never in the URL). The server closes the socket when the token expires.

### Real-time events

Every socket joins a room named after its user id. The events follow the proposal:

| Event | Purpose |
| --- | --- |
| `message:encrypted` | The browser sends ciphertext. The server validates it, stores it and acknowledges it. |
| `message:stored` | The server pushes a stored message to the recipient. |
| `message:ack` | Delivered and read receipts back to the sender. |
| `message:resend-request` | A contact's new device asks the sender to resend messages. |
| `call:incoming`, `call:answered`, `call:ended` | Call setup. The first offer and answer go through REST, so they are saved with the call. |
| `call:signal` | The callee's device reports it is ringing. |
| `signal:offer`, `signal:answer`, `signal:ice-candidate` | WebRTC renegotiation and ICE restart during a live call. |
| `session:expired` | The access token ran out. The socket closes. |

Call events are relayed only between the two people in a live call, and each socket is limited to 60 call events and 30 messages per 10 seconds.

### Calls

```mermaid
sequenceDiagram
  participant A as Alice (caller)
  participant S as Server
  participant B as Bob (callee)
  A->>S: POST /api/calls/start (SDP offer)
  S->>B: call:incoming
  B->>S: call:signal ringing
  Note over S: INITIATED → RINGING
  B->>S: POST /api/calls/:id/status ACTIVE (SDP answer)
  S->>A: call:answered
  A-->>B: WebRTC media, peer to peer (DTLS-SRTP)
  Note over A,B: If the connection drops, the caller sends one ICE restart via signal:offer / signal:answer
  A->>S: POST /api/calls/:id/status ENDED
  S->>B: call:ended
```

The call status moves through INITIATED, RINGING, ACTIVE, then ENDED or FAILED, and a finished call can't be reopened. Only the two participants can see or change a call.

### Data model

```mermaid
erDiagram
  User ||--o{ Session : has
  User ||--o{ KeyBundle : publishes
  KeyBundle ||--o{ OneTimePreKey : holds
  User ||--o{ Message : sends
  User ||--o{ Message : receives
  Message ||--o| Attachment : "optional metadata"
  User ||--o{ CallSession : "takes part in"
```

| Table | Main fields | Notes |
| --- | --- | --- |
| `User` | email, username, `passwordHash`, `identityKeyPublic` | No private keys |
| `Session` | `refreshToken` (SHA-256 hash), `expiresAt` | One per login |
| `KeyBundle` | identity key, signed pre-key and signature, registration id | Replaced when a device publishes new keys |
| `OneTimePreKey` | `keyId`, public key, `consumed` | Claimed atomically, one per bundle fetch |
| `Message` | `ciphertext`, `ratchetHeader`, `metadata`, `sentAt`, `deliveredAt`, `readAt`, `resendRequestedAt` | Ciphertext only |
| `Attachment` | media type, URL, nonce, size | Optional encrypted attachment metadata. The decryption key is refused by the API |
| `CallSession` | participants, offer and answer SDP, status, times | Call history |

### Deployment

`docker-compose.yml` runs three containers:

- PostgreSQL, not published to the host;
- the backend, which applies database migrations at start;
- the built frontend.

All run as unprivileged users, and ports are bound to `127.0.0.1` by default. `docker-compose.https.yml` adds Caddy in front, with automatic HTTPS certificates, and leaves Caddy as the only way in. `scripts/tunnel.sh` publishes a development copy through a temporary Cloudflare HTTPS address for testing across devices. Details are in `docs/DEPLOYMENT.md`.
