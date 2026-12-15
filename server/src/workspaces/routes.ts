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
import { requireWorkspaceAdmin, requireWorkspaceRole } from "../middleware/workspaceAccess.js";
import {
  Client,
  Project,
  ProjectMembership,
  Team,
  User,
  Workspace,
  WorkspaceMembership,
} from "../models/schemas.js";
import { userRoleSchema } from "@projectflow/shared";

const router = Router();
const workspaceIdSchema = z.string().refine(isValidObjectId);
const nameSchema = z.object({ name: z.string().trim().min(1).max(200) });
const clientSchema = nameSchema.extend({
  contacts: z.array(z.object({
    name: z.string().trim().max(120).optional(),
    email: z.string().email().max(254).optional(),
  })).max(100).default([]),
});
const teamSchema = nameSchema.extend({
  managerId: z.string().refine(isValidObjectId).optional(),
  memberIds: z.array(z.string().refine(isValidObjectId)).max(500).default([]),
  weeklyCapacityHours: z.number().min(0).max(1680).default(40),
});
const projectSchema = nameSchema.extend({
  clientId: z.string().refine(isValidObjectId).optional(),
  description: z.string().max(10_000).optional(),
  managerId: z.string().refine(isValidObjectId).optional(),
  teamIds: z.array(z.string().refine(isValidObjectId)).max(100).default([]),
  status: z.enum(["planning", "active", "on_hold", "completed", "archived"]).default("planning"),
  startAt: z.coerce.date().optional(),
  dueAt: z.coerce.date().optional(),
  timezone: z.string().max(80).default("UTC"),
});
const membershipSchema = z.object({
  userId: z.string().refine(isValidObjectId),
  role: userRoleSchema,
});

type AsyncRequestHandler = (
  request: Request,
  response: Response,
  next: NextFunction,
) => Promise<unknown>;

function asyncRoute(handler: AsyncRequestHandler): RequestHandler {
  return (request, response, next): void => {
    void handler(request, response, next).catch(next);
  };
}

function validateWorkspaceId(request: Parameters<typeof requireWorkspaceRole>[0], response: Parameters<typeof requireWorkspaceRole>[1], next: Parameters<typeof requireWorkspaceRole>[2]) {
  if (!workspaceIdSchema.safeParse(request.params.workspaceId).success) {
    sendError(response, 400, "INVALID_WORKSPACE", "Workspace ID is invalid");
    return;
  }
  next();
}

router.use(requireAuth, validateWorkspaceId, requireWorkspaceRole);

router.get("/:workspaceId/clients", asyncRoute(async (request, response) => {
  const clients = await Client.find({ workspaceId: request.params.workspaceId }).sort({ name: 1 }).lean();
  response.json({ clients });
}));

router.post("/:workspaceId/clients", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  const parsed = clientSchema.safeParse(request.body);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid client details");
    return;
  }
  const client = await Client.create({ ...parsed.data, workspaceId: request.params.workspaceId });
  response.status(201).json({ client });
}));

router.get("/:workspaceId/clients/:clientId", asyncRoute(async (request, response) => {
  if (!isValidObjectId(request.params.clientId)) {
    sendError(response, 400, "INVALID_CLIENT", "Client ID is invalid");
    return;
  }
  const client = await Client.findOne({
    _id: request.params.clientId,
    workspaceId: request.params.workspaceId,
  }).lean();
  if (!client) {
    sendError(response, 404, "NOT_FOUND", "Client not found");
    return;
  }
  response.json({ client });
}));

router.patch("/:workspaceId/clients/:clientId", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  if (!isValidObjectId(request.params.clientId)) {
    sendError(response, 400, "INVALID_CLIENT", "Client ID is invalid");
    return;
  }
  const parsed = clientSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid client update");
    return;
  }
  const client = await Client.findOneAndUpdate(
    { _id: request.params.clientId, workspaceId: request.params.workspaceId },
    { $set: parsed.data },
    { new: true, runValidators: true },
  );
  if (!client) {
    sendError(response, 404, "NOT_FOUND", "Client not found");
    return;
  }
  response.json({ client });
}));

router.delete("/:workspaceId/clients/:clientId", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  if (!isValidObjectId(request.params.clientId)) {
    sendError(response, 400, "INVALID_CLIENT", "Client ID is invalid");
    return;
  }
  const deleted = await Client.findOneAndDelete({
    _id: request.params.clientId,
    workspaceId: request.params.workspaceId,
  });
  if (!deleted) {
    sendError(response, 404, "NOT_FOUND", "Client not found");
    return;
  }
  response.status(204).end();
}));

router.get("/:workspaceId/teams", asyncRoute(async (request, response) => {
  const teams = await Team.find({ workspaceId: request.params.workspaceId }).sort({ name: 1 }).lean();
  response.json({ teams });
}));

router.post("/:workspaceId/teams", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  const parsed = teamSchema.safeParse(request.body);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid team details");
    return;
  }
  const { managerId, memberIds, ...teamFields } = parsed.data;
  const userIds = [...new Set([...(managerId ? [managerId] : []), ...memberIds])];
  if (userIds.length && (await User.countDocuments({ _id: { $in: userIds }, disabledAt: null })) !== userIds.length) {
    sendError(response, 400, "INVALID_MEMBERS", "Team members must be active users");
    return;
  }
  const team = await Team.create({
    ...teamFields,
    workspaceId: request.params.workspaceId,
    managerId,
    memberIds,
  });
  response.status(201).json({ team });
}));

router.get("/:workspaceId/projects", asyncRoute(async (request, response) => {
  const projects = await Project.find({ workspaceId: request.params.workspaceId }).sort({ updatedAt: -1 }).lean();
  response.json({ projects });
}));

router.post("/:workspaceId/projects", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  const parsed = projectSchema.safeParse(request.body);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid project details");
    return;
  }
  const workspaceId = request.params.workspaceId;
  const managerId = parsed.data.managerId ?? request.auth?.userId;
  if (!managerId || !(await WorkspaceMembership.exists({ workspaceId, userId: managerId }))) {
    sendError(response, 400, "INVALID_MANAGER", "Project manager must belong to this workspace");
    return;
  }
  if (parsed.data.clientId && !(await Client.exists({ _id: parsed.data.clientId, workspaceId }))) {
    sendError(response, 400, "INVALID_CLIENT", "Client must belong to this workspace");
    return;
  }
  if (parsed.data.teamIds.length && (await Team.countDocuments({
    _id: { $in: parsed.data.teamIds },
    workspaceId,
  })) !== parsed.data.teamIds.length) {
    sendError(response, 400, "INVALID_TEAMS", "Project teams must belong to this workspace");
    return;
  }
  const project = await Project.create({ ...parsed.data, managerId, workspaceId });
  await ProjectMembership.create({ projectId: project._id, userId: managerId, role: "project_manager" });
  response.status(201).json({ project });
}));

router.get("/:workspaceId/members", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  const members = await WorkspaceMembership.find({ workspaceId: request.params.workspaceId })
    .populate("userId", "email displayName")
    .lean();
  response.json({ members });
}));

router.post("/:workspaceId/members", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  const parsed = membershipSchema.safeParse(request.body);
  if (!parsed.success || parsed.data.role === "workspace_owner") {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid workspace member details");
    return;
  }
  if (!(await User.exists({ _id: parsed.data.userId, disabledAt: null }))) {
    sendError(response, 404, "USER_NOT_FOUND", "Active user not found");
    return;
  }
  if (await WorkspaceMembership.exists({
    workspaceId: request.params.workspaceId,
    userId: parsed.data.userId,
  })) {
    sendError(response, 409, "MEMBERSHIP_EXISTS", "User is already a workspace member");
    return;
  }
  const membership = await WorkspaceMembership.create({
    workspaceId: request.params.workspaceId,
    ...parsed.data,
  });
  response.status(201).json({ membership });
}));

router.patch("/:workspaceId/members/:userId", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  const parsed = z.object({ role: userRoleSchema }).safeParse(request.body);
  if (!isValidObjectId(request.params.userId) || !parsed.success || parsed.data.role === "workspace_owner") {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid workspace role update");
    return;
  }
  const membership = await WorkspaceMembership.findOneAndUpdate(
    {
      workspaceId: request.params.workspaceId,
      userId: request.params.userId,
      role: { $ne: "workspace_owner" },
    },
    { $set: { role: parsed.data.role } },
    { new: true },
  );
  if (!membership) {
    sendError(response, 404, "MEMBERSHIP_NOT_FOUND", "Workspace membership not found");
    return;
  }
  response.json({ membership });
}));

router.delete("/:workspaceId/members/:userId", requireWorkspaceAdmin, asyncRoute(async (request, response) => {
  if (!isValidObjectId(request.params.userId)) {
    sendError(response, 400, "INVALID_USER", "User ID is invalid");
    return;
  }
  const deleted = await WorkspaceMembership.findOneAndDelete({
    workspaceId: request.params.workspaceId,
    userId: request.params.userId,
    role: { $ne: "workspace_owner" },
  });
  if (!deleted) {
    sendError(response, 404, "MEMBERSHIP_NOT_FOUND", "Workspace membership not found");
    return;
  }
  await ProjectMembership.deleteMany({ userId: request.params.userId });
  response.status(204).end();
}));

export { router as workspaceRouter };
