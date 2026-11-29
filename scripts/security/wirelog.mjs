// Plain TCP relay 127.0.0.1:4100 -> 127.0.0.1:4000 that appends every byte in
// both directions to out/wire.log, like a packet capture of the unencrypted hop.
// Run the frontend dev server through it:
//   BACKEND_URL=http://127.0.0.1:4100 VITE_API_URL=/api VITE_SOCKET_URL=/ npx vite --host 127.0.0.1
// Bytes are stored one UTF-8 character per byte; wiredecode.mjs reads them back.
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
fs.mkdirSync(outDir, { recursive: true });
const out = fs.createWriteStream(path.join(outDir, "wire.log"), { flags: "a" });
let n = 0;
net
  .createServer((client) => {
    const id = (n += 1);
    const server = net.connect(4000, "127.0.0.1");
    const log = (dir) => (chunk) => out.write(`\n--- conn ${id} ${dir} ${new Date().toISOString()} ---\n${chunk.toString("latin1")}`);
    client.on("data", log("browser->server"));
    server.on("data", log("server->browser"));
    client.pipe(server).pipe(client);
    client.on("error", () => server.destroy());
    server.on("error", () => client.destroy());
  })
  .listen(4100, "127.0.0.1", () => console.log("wire logger on 127.0.0.1:4100 -> 4000"));
