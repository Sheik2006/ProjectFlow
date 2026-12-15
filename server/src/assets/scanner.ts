import { createConnection } from "node:net";
import { env } from "../config/env.js";

const CHUNK_SIZE = 1024 * 1024;
const MAX_SCAN_RESPONSE = 4096;

export interface ScannerAddress {
  host: string;
  port: number;
}

export class MalwareDetectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalwareDetectedError";
  }
}

export async function scanAsset(
  buffer: Buffer,
  address: ScannerAddress = { host: env.CLAMAV_HOST, port: env.CLAMAV_PORT },
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(address);
    const responseChunks: Buffer[] = [];
    let responseLength = 0;
    let settled = false;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };

    socket.setTimeout(30_000);
    socket.once("timeout", () => finish(new Error("Antivirus scan timed out")));
    socket.once("error", (error) => finish(new Error(`Antivirus scanner unavailable: ${error.message}`)));
    socket.once("connect", () => {
      socket.write(Buffer.from("zINSTREAM\0"));
      for (let offset = 0; offset < buffer.length; offset += CHUNK_SIZE) {
        const chunk = buffer.subarray(offset, Math.min(offset + CHUNK_SIZE, buffer.length));
        const length = Buffer.alloc(4);
        length.writeUInt32BE(chunk.length);
        socket.write(length);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
    socket.on("data", (chunk: Buffer) => {
      responseLength += chunk.length;
      if (responseLength > MAX_SCAN_RESPONSE) {
        finish(new Error("Antivirus scanner returned an oversized response"));
        return;
      }
      responseChunks.push(chunk);
      const response = Buffer.concat(responseChunks).toString("utf8");
      if (!response.includes("\0")) return;
      if (response.includes("FOUND")) {
        finish(new MalwareDetectedError("Uploaded file failed malware scanning"));
      } else if (response.includes("OK")) {
        finish();
      } else {
        finish(new Error("Antivirus scanner returned an invalid response"));
      }
    });
  });
}
