import { createServer } from "node:net";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { MalwareDetectedError, scanAsset } from "./scanner.js";

const servers: ReturnType<typeof createServer>[] = [];

async function listenWithVerdict(verdict: string) {
  const server = createServer((socket) => {
    let data = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      data = Buffer.concat([data, chunk]);
      if (data.includes(Buffer.alloc(4))) {
        socket.end(`stream: ${verdict}\0`);
      }
    });
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP scanner test server");
  return { host: "127.0.0.1", port: address.port };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
});

describe("ClamAV asset scanning", () => {
  it("accepts a clean scanner verdict", async () => {
    const address = await listenWithVerdict("OK");
    await expect(scanAsset(Buffer.from("%PDF-test"), address)).resolves.toBeUndefined();
  });

  it("rejects infected content", async () => {
    const address = await listenWithVerdict("Eicar-Test-Signature FOUND");
    await expect(scanAsset(Buffer.from("infected"), address)).rejects.toBeInstanceOf(MalwareDetectedError);
  });
});
