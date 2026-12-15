import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { app } from "./app.js";

describe("GET /api/v1/health", () => {
  it("returns the application health status", async () => {
    const server = app.listen(0, "127.0.0.1");

    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Expected the health test server to have a TCP address");
      }

      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/health`, {
        headers: { connection: "close" },
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "ok" });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
