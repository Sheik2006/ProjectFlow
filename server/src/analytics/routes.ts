import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import { isValidObjectId, Types } from "mongoose";
import { z } from "zod";
import { requireAuth, sendError } from "../middleware/auth.js";
import {
  requireWorkspaceAdmin,
  requireWorkspaceRole,
} from "../middleware/workspaceAccess.js";
import {
  Project,
  ProjectMembership,
  Task,
  Team,
  WorkspaceMembership,
} from "../models/schemas.js";
import {
  countWorkingDays,
  progressPercent,
  utilizationPercent,
} from "./metrics.js";

const router = Router();

type AsyncHandler = (request: Request, response: Response, next: NextFunction) => Promise<unknown>;
function asyncRoute(handler: AsyncHandler): RequestHandler {
  return (request, response, next): void => {
    void handler(request, response, next).catch(next);
  };
}

const validateWorkspaceId: RequestHandler = (request, response, next) => {
  if (!isValidObjectId(request.params.workspaceId)) {
    sendError(response, 400, "INVALID_WORKSPACE", "Workspace ID is invalid");
    return;
  }
  next();
};

async function authorizeProjectAnalytics(request: Request, response: Response) {
  const projectId = request.params.projectId;
  if (!isValidObjectId(projectId) || !request.auth) {
    sendError(response, 400, "INVALID_PROJECT", "Project ID is invalid");
    return null;
  }
  const project = await Project.findById(projectId).lean();
  if (!project) {
    sendError(response, 404, "NOT_FOUND", "Project not found");
    return null;
  }
  const [projectMember, workspaceMembership] = await Promise.all([
    ProjectMembership.exists({ projectId, userId: request.auth.userId }),
    WorkspaceMembership.findOne({
      workspaceId: project.workspaceId,
      userId: request.auth.userId,
    }).lean(),
  ]);
  if (!projectMember && !workspaceMembership) {
    sendError(response, 403, "FORBIDDEN", "Project analytics access denied");
    return null;
  }
  return project;
}

router.get(
  "/projects/:projectId/analytics/progress",
  requireAuth,
  asyncRoute(async (request, response) => {
    const project = await authorizeProjectAnalytics(request, response);
    if (!project) return;

    const [summary] = await Task.aggregate<{
      total: number;
      completed: number;
      blocked: number;
      inProgress: number;
      overdue: number;
    }>([
      { $match: { projectId: project._id } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ["$status", "done"] }, 1, 0] } },
          blocked: { $sum: { $cond: [{ $eq: ["$status", "blocked"] }, 1, 0] } },
          inProgress: { $sum: { $cond: [{ $eq: ["$status", "in_progress"] }, 1, 0] } },
          overdue: {
            $sum: {
              $cond: [
                { $and: [{ $ne: ["$status", "done"] }, { $lt: ["$dueAt", new Date()] }] },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);

    const totals = summary ?? { total: 0, completed: 0, blocked: 0, inProgress: 0, overdue: 0 };
    response.json({
      projectId: project._id.toString(),
      totalTasks: totals.total,
      completedTasks: totals.completed,
      progressPercent: progressPercent(totals.completed, totals.total),
      blockedTasks: totals.blocked,
      inProgressTasks: totals.inProgress,
      overdueTasks: totals.overdue,
      calculatedAt: new Date().toISOString(),
    });
  }),
);

router.get(
  "/workspaces/:workspaceId/analytics/resources",
  requireAuth,
  validateWorkspaceId,
  requireWorkspaceRole,
  asyncRoute(async (request, response) => {
    const workspaceId = request.params.workspaceId;
    if (typeof workspaceId !== "string") {
      sendError(response, 400, "INVALID_WORKSPACE", "Workspace ID is invalid");
      return;
    }
    const parsed = z.object({
      from: z.coerce.date(),
      to: z.coerce.date(),
    }).refine((range) => range.to >= range.from, {
      message: "to must be on or after from",
    }).safeParse(request.query);
    if (!parsed.success) {
      sendError(response, 400, "VALIDATION_ERROR", "Provide a valid inclusive from/to date range");
      return;
    }

    const rangeDays = countWorkingDays(parsed.data.from, parsed.data.to);
    const capacityHoursForRange = (weeklyHours: number) => weeklyHours * rangeDays / 5;
    const projectIds = await Project.find({ workspaceId }).distinct("_id");
    const teamRows = await Team.find({ workspaceId })
      .select("name weeklyCapacityHours")
      .sort({ name: 1 })
      .lean();
    const workload = await Task.aggregate<{
      _id: Types.ObjectId | null;
      assignedHours: number;
      taskCount: number;
    }>([
      {
        $match: {
          projectId: { $in: projectIds },
          teamId: { $ne: null },
          status: { $ne: "done" },
          startAt: { $lte: parsed.data.to },
          dueAt: { $gte: parsed.data.from },
        },
      },
      {
        $group: {
          _id: "$teamId",
          assignedHours: { $sum: "$remainingHours" },
          taskCount: { $sum: 1 },
        },
      },
    ]);
    const workloadByTeam = new Map(
      workload.map((team) => [team._id?.toString() ?? "", team]),
    );
    const teams = teamRows.map((team) => {
      const assigned = workloadByTeam.get(team._id.toString());
      const availableHours = capacityHoursForRange(team.weeklyCapacityHours);
      return {
        teamId: team._id.toString(),
        teamName: team.name,
        assignedHours: assigned?.assignedHours ?? 0,
        availableHours: Math.round(availableHours * 100) / 100,
        utilizationPercent: utilizationPercent(assigned?.assignedHours ?? 0, availableHours),
        scheduledTasks: assigned?.taskCount ?? 0,
      };
    });
    response.json({
      workspaceId,
      range: {
        from: parsed.data.from.toISOString(),
        to: parsed.data.to.toISOString(),
        workingDays: rangeDays,
      },
      teams,
    });
  }),
);

router.get(
  "/workspaces/:workspaceId/admin/overview",
  requireAuth,
  validateWorkspaceId,
  requireWorkspaceRole,
  requireWorkspaceAdmin,
  asyncRoute(async (request, response) => {
    const workspaceIdParam = request.params.workspaceId;
    if (typeof workspaceIdParam !== "string") {
      sendError(response, 400, "INVALID_WORKSPACE", "Workspace ID is invalid");
      return;
    }
    const workspaceId = new Types.ObjectId(workspaceIdParam);
    const [projectGroups, taskSummary, teamCount, memberCount] = await Promise.all([
      Project.aggregate<{ _id: string; count: number }>([
        { $match: { workspaceId } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Task.aggregate<{ total: number; completed: number; overdue: number; blocked: number }>([
        {
          $lookup: {
            from: Project.collection.name,
            localField: "projectId",
            foreignField: "_id",
            as: "project",
          },
        },
        { $unwind: "$project" },
        { $match: { "project.workspaceId": workspaceId } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            completed: { $sum: { $cond: [{ $eq: ["$status", "done"] }, 1, 0] } },
            blocked: { $sum: { $cond: [{ $eq: ["$status", "blocked"] }, 1, 0] } },
            overdue: {
              $sum: {
                $cond: [
                  { $and: [{ $ne: ["$status", "done"] }, { $lt: ["$dueAt", new Date()] }] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
      Team.countDocuments({ workspaceId }),
      WorkspaceMembership.countDocuments({ workspaceId }),
    ]);
    const tasks = taskSummary[0] ?? { total: 0, completed: 0, overdue: 0, blocked: 0 };
    response.json({
      workspaceId: workspaceIdParam,
      projectsByStatus: Object.fromEntries(projectGroups.map((group) => [group._id, group.count])),
      taskSummary: {
        total: tasks.total,
        completed: tasks.completed,
        overdue: tasks.overdue,
        blocked: tasks.blocked,
        progressPercent: progressPercent(tasks.completed, tasks.total),
      },
      teamCount,
      memberCount,
      calculatedAt: new Date().toISOString(),
    });
  }),
);

router.get(
  "/workspaces/:workspaceId/admin/team-performance",
  requireAuth,
  validateWorkspaceId,
  requireWorkspaceRole,
  requireWorkspaceAdmin,
  asyncRoute(async (request, response) => {
    const workspaceIdParam = request.params.workspaceId;
    if (typeof workspaceIdParam !== "string") {
      sendError(response, 400, "INVALID_WORKSPACE", "Workspace ID is invalid");
      return;
    }
    const workspaceId = new Types.ObjectId(workspaceIdParam);
    const projects = await Project.find({ workspaceId }).distinct("_id");
    const [teams, taskGroups] = await Promise.all([
      Team.find({ workspaceId }).select("name managerId").sort({ name: 1 }).lean(),
      Task.aggregate<{
        _id: Types.ObjectId;
        total: number;
        completed: number;
        overdue: number;
        blocked: number;
        remainingHours: number;
      }>([
        {
          $match: {
            projectId: { $in: projects },
            teamId: { $ne: null },
          },
        },
        {
          $group: {
            _id: "$teamId",
            total: { $sum: 1 },
            completed: { $sum: { $cond: [{ $eq: ["$status", "done"] }, 1, 0] } },
            blocked: { $sum: { $cond: [{ $eq: ["$status", "blocked"] }, 1, 0] } },
            overdue: {
              $sum: {
                $cond: [
                  { $and: [{ $ne: ["$status", "done"] }, { $lt: ["$dueAt", new Date()] }] },
                  1,
                  0,
                ],
              },
            },
            remainingHours: {
              $sum: { $cond: [{ $ne: ["$status", "done"] }, "$remainingHours", 0] },
            },
          },
        },
      ]),
    ]);
    const tasksByTeam = new Map(taskGroups.map((group) => [group._id.toString(), group]));
    response.json({
      workspaceId: workspaceIdParam,
      teams: teams.map((team) => {
        const stats = tasksByTeam.get(team._id.toString());
        return {
          teamId: team._id.toString(),
          teamName: team.name,
          managerId: team.managerId?.toString() ?? null,
          taskCount: stats?.total ?? 0,
          completedTasks: stats?.completed ?? 0,
          overdueTasks: stats?.overdue ?? 0,
          blockedTasks: stats?.blocked ?? 0,
          remainingHours: stats?.remainingHours ?? 0,
          completionPercent: progressPercent(stats?.completed ?? 0, stats?.total ?? 0),
        };
      }),
    });
  }),
);

export { router as analyticsRouter };
