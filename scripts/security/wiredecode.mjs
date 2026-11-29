// Rebuilds each connection's byte stream from wire.log, decodes WebSocket frames
// (unmasking browser->server frames, as RFC 6455 requires), and writes everything
// readable to wire-decoded.txt: HTTP requests/responses plus every WebSocket
// text frame. Searching that file is a fair test for plaintext on the wire.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
const raw = fs.readFileSync(path.join(dir, "wire.log"), "utf8") // the logger stored each byte as one UTF-8 character;
const header = /\n--- conn (\d+) (browser->server|server->browser) [^\n]* ---\n/g;
const streams = new Map();
let match;
let last = null;
while ((match = header.exec(raw))) {
  if (last) streams.get(last.key).push(raw.slice(last.end, match.index));
  const key = `${match[1]} ${match[2]}`;
  if (!streams.has(key)) streams.set(key, []);
  last = { key, end: header.lastIndex };
}
if (last) streams.get(last.key).push(raw.slice(last.end));

const decodeFrames = (buf) => {
  const texts = [];
  let i = 0;
  while (i + 2 <= buf.length) {
    const opcode = buf[i] & 0x0f;
    const masked = (buf[i + 1] & 0x80) !== 0;
    let len = buf[i + 1] & 0x7f;
    let p = i + 2;
    if (len === 126) { len = buf.readUInt16BE(p); p += 2; }
    else if (len === 127) { len = Number(buf.readBigUInt64BE(p)); p += 8; }
    const mask = masked ? buf.subarray(p, p + 4) : null;
    if (masked) p += 4;
    if (p + len > buf.length) break;
    const payload = Buffer.from(buf.subarray(p, p + len));
    if (mask) for (let k = 0; k < payload.length; k++) payload[k] ^= mask[k % 4];
    if (opcode === 1) texts.push(payload.toString("utf8"));
    i = p + len;
  }
  return texts;
};

const out = [];
let wsFrames = 0;
for (const [key, chunks] of [...streams].sort()) {
  const buf = Buffer.from(chunks.join(""), "latin1");
  const text = buf.toString("latin1");
  const upgraded = /^HTTP\/1\.1 101/m.test(streams.get(key.replace("browser->server", "server->browser"))?.join("") ?? "")
    || /^HTTP\/1\.1 101/m.test(text);
  out.push(`===== conn ${key} =====`);
  if (upgraded) {
    const end = text.indexOf("\r\n\r\n");
    out.push(text.slice(0, end + 4));
    const frames = decodeFrames(buf.subarray(end + 4));
    wsFrames += frames.length;
    frames.forEach((f) => out.push(`[ws] ${f}`));
  } else {
    out.push(text);
  }
}
fs.writeFileSync(path.join(dir, "wire-decoded.txt"), out.join("\n"));
console.log(`connections: ${new Set([...streams.keys()].map((k) => k.split(" ")[0])).size}, websocket text frames decoded: ${wsFrames}`);
