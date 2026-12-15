import cors from "cors";
import express from "express";
import { authRouter } from "./auth/routes.js";
import { env } from "./config/env.js";
import { workspaceRouter } from "./workspaces/routes.js";
import { projectWorkflowRouter } from "./projects/routes.js";
import { assetReviewRouter } from "./assets/routes.js";
import { activityRouter } from "./activity/routes.js";
import { attachUserStream } from "./realtime/eventStream.js";
import { requireAuth } from "./middleware/auth.js";
import { analyticsRouter } from "./analytics/routes.js";

export const app = express();

app.disable("x-powered-by");
app.use(cors({ origin: env.CLIENT_ORIGIN, credentials: true }));
app.use(express.json({ limit: "1mb" }));

app.get("/api/v1/health", (_request, response) => {
  response.json({ status: "ok" });
});

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/workspaces", workspaceRouter);
app.use("/api/v1/projects", projectWorkflowRouter);
app.use("/api/v1/projects", assetReviewRouter);
app.use("/api/v1", activityRouter);
app.use("/api/v1", analyticsRouter);
app.get("/api/v1/events", requireAuth, (request, response) => {
  const userId = request.auth?.userId;
  if (!userId) {
    response.status(401).end();
    return;
  }
  const detach = attachUserStream(userId, response);
  response.on("close", detach);
});
app.use((_request, response) => {
  response.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
});

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  console.error("Request failed", error);
  response.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Request failed" } });
});
