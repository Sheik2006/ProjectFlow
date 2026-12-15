import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import { isValidObjectId } from "mongoose";
import { z } from "zod";
import { requireAuth, sendError } from "../middleware/auth.js";
import { ActivityEvent, Notification, Project, ProjectMembership } from "../models/schemas.js";

const router = Router();

type AsyncHandler = (request: Request, response: Response, next: NextFunction) => Promise<unknown>;
function asyncRoute(handler: AsyncHandler): RequestHandler {
  return (request, response, next): void => {
    void handler(request, response, next).catch(next);
  };
}

async function authorizeProject(projectId: string, userId: string | undefined, response: Response) {
  if (!isValidObjectId(projectId) || !userId) {
    sendError(response, 400, "INVALID_PROJECT", "Project ID is invalid");
    return false;
  }
  const project = await Project.findById(projectId).lean();
  if (!project) {
    sendError(response, 404, "NOT_FOUND", "Project not found");
    return false;
  }
  const membership = await ProjectMembership.exists({ projectId, userId });
  if (!membership && project.managerId.toString() !== userId) {
    sendError(response, 403, "FORBIDDEN", "Project access denied");
    return false;
  }
  return true;
}

router.use(requireAuth);

router.get("/projects/:projectId/activity", asyncRoute(async (request, response) => {
  const projectId = request.params.projectId;
  if (typeof projectId !== "string" || !(await authorizeProject(projectId, request.auth?.userId, response))) return;
  const parsed = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    before: z.coerce.date().optional(),
  }).safeParse(request.query);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid activity pagination");
    return;
  }
  const filter = {
    projectId,
    ...(parsed.data.before ? { createdAt: { $lt: parsed.data.before } } : {}),
  };
  const events = await ActivityEvent.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(parsed.data.limit)
    .populate("actorId", "displayName")
    .lean();
  response.json({ events, nextBefore: events.at(-1)?.createdAt ?? null });
}));

router.get("/notifications", asyncRoute(async (request, response) => {
  const parsed = z.object({
    unreadOnly: z.enum(["true", "false"]).default("false"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }).safeParse(request.query);
  if (!parsed.success || !request.auth) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid notification query");
    return;
  }
  const notifications = await Notification.find({
    recipientId: request.auth.userId,
    ...(parsed.data.unreadOnly === "true" ? { readAt: null } : {}),
  }).sort({ createdAt: -1 }).limit(parsed.data.limit).lean();
  response.json({ notifications });
}));

router.patch("/notifications/read-all", asyncRoute(async (request, response) => {
  if (!request.auth) {
    sendError(response, 401, "UNAUTHENTICATED", "Sign in required");
    return;
  }
  const result = await Notification.updateMany(
    { recipientId: request.auth.userId, readAt: null },
    { $set: { readAt: new Date() } },
  );
  response.json({ modifiedCount: result.modifiedCount });
}));

router.patch("/notifications/:notificationId/read", asyncRoute(async (request, response) => {
  if (!request.auth || !isValidObjectId(request.params.notificationId)) {
    sendError(response, 400, "INVALID_NOTIFICATION", "Notification ID is invalid");
    return;
  }
  const notification = await Notification.findOneAndUpdate(
    { _id: request.params.notificationId, recipientId: request.auth.userId },
    { $set: { readAt: new Date() } },
    { new: true },
  );
  if (!notification) {
    sendError(response, 404, "NOT_FOUND", "Notification not found");
    return;
  }
  response.json({ notification });
}));

export { router as activityRouter };
