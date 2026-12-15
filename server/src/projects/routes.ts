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
import {
  ActivityEvent,
  Project,
  ProjectMembership,
  SchedulePlan,
  Task,
  Team,
  OutboxEvent,
} from "../models/schemas.js";
import { replanFromDelay, ScheduleCycleError } from "../scheduling/replan.js";

const router = Router();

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

async function requireProjectMember(request: Request, response: Response, next: NextFunction) {
  try {
    if (!request.auth) {
      sendError(response, 401, "UNAUTHENTICATED", "Sign in required");
      return;
    }
    const projectId = request.params.projectId;
    if (!isValidObjectId(projectId)) {
      sendError(response, 400, "INVALID_PROJECT", "Project ID is invalid");
      return;
    }
    const project = await Project.findById(projectId).lean();
    if (!project) {
      sendError(response, 404, "NOT_FOUND", "Project not found");
      return;
    }
    const membership = await ProjectMembership.findOne({
      projectId,
      userId: request.auth.userId,
    }).lean();
    if (!membership && project.managerId?.toString() !== request.auth.userId) {
      sendError(response, 403, "FORBIDDEN", "Project access denied");
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
}

router.use(requireAuth);

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10_000).default(""),
  teamId: z.string().refine(isValidObjectId).nullable().default(null),
  assigneeIds: z.array(z.string().refine(isValidObjectId)).max(50).default([]),
  priority: z.enum(["low", "medium", "high", "critical"]).default("medium"),
  status: z.enum(["backlog", "ready", "in_progress", "in_review", "blocked", "done"]).default("backlog"),
  estimateHours: z.number().min(0).max(100000).default(0),
  remainingHours: z.number().min(0).max(100000).optional(),
  startAt: z.coerce.date().nullable().optional(),
  dueAt: z.coerce.date().nullable().optional(),
  dependencyIds: z.array(z.string().refine(isValidObjectId)).max(500).default([]),
  manuallyConstrained: z.boolean().default(false),
});

router.get("/:projectId/tasks", requireProjectMember, asyncRoute(async (request, response) => {
  const tasks = await Task.find({ projectId: request.params.projectId })
    .sort({ dueAt: 1, createdAt: 1 })
    .lean();
  response.json({ tasks });
}));

router.post("/:projectId/tasks", requireProjectMember, asyncRoute(async (request, response) => {
  const parsed = createTaskSchema.safeParse(request.body);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid task details");
    return;
  }
  if (parsed.data.dependencyIds.length) {
    const count = await Task.countDocuments({
      _id: { $in: parsed.data.dependencyIds },
      projectId: request.params.projectId,
    });
    if (count !== parsed.data.dependencyIds.length) {
      sendError(response, 400, "INVALID_DEPENDENCY", "Dependencies must belong to this project");
      return;
    }
  }
  const task = await Task.create({
    ...parsed.data,
    projectId: request.params.projectId,
    remainingHours: parsed.data.remainingHours ?? parsed.data.estimateHours,
  });
  await ActivityEvent.create({
    projectId: request.params.projectId,
    actorId: request.auth?.userId,
    type: "task.created",
    resourceType: "task",
    resourceId: task._id,
    metadata: { title: task.title },
  });
  response.status(201).json({ task });
}));

router.patch("/:projectId/tasks/:taskId", requireProjectMember, asyncRoute(async (request, response) => {
  if (!isValidObjectId(request.params.taskId)) {
    sendError(response, 400, "INVALID_TASK", "Task ID is invalid");
    return;
  }
  const parsed = createTaskSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid task update");
    return;
  }
  const task = await Task.findOneAndUpdate(
    { _id: request.params.taskId, projectId: request.params.projectId },
    { $set: parsed.data },
    { new: true, runValidators: true },
  );
  if (!task) {
    sendError(response, 404, "NOT_FOUND", "Task not found");
    return;
  }
  await ActivityEvent.create({
    projectId: request.params.projectId,
    actorId: request.auth?.userId,
    type: "task.updated",
    resourceType: "task",
    resourceId: task._id,
    metadata: { status: task.status, priority: task.priority },
  });
  response.json({ task });
}));

router.post("/:projectId/tasks/:taskId/dependencies/:dependencyId", requireProjectMember, asyncRoute(async (request, response) => {
  if (!isValidObjectId(request.params.taskId) || !isValidObjectId(request.params.dependencyId)) {
    sendError(response, 400, "INVALID_DEPENDENCY", "Task or dependency ID is invalid");
    return;
  }
  if (request.params.taskId === request.params.dependencyId) {
    sendError(response, 400, "DEPENDENCY_CYCLE", "A task cannot depend on itself");
    return;
  }
  const tasks = await Task.find({
    projectId: request.params.projectId,
    _id: { $in: [request.params.taskId, request.params.dependencyId] },
  }).lean();
  if (tasks.length !== 2) {
    sendError(response, 404, "NOT_FOUND", "Task or dependency not found");
    return;
  }
  const task = await Task.findOneAndUpdate(
    { _id: request.params.taskId, projectId: request.params.projectId },
    { $addToSet: { dependencyIds: request.params.dependencyId } },
    { new: true, runValidators: true },
  );
  if (!task) {
    sendError(response, 404, "NOT_FOUND", "Task not found");
    return;
  }
  response.json({ task });
}));

router.delete("/:projectId/tasks/:taskId/dependencies/:dependencyId", requireProjectMember, asyncRoute(async (request, response) => {
  const task = await Task.findOneAndUpdate(
    { _id: request.params.taskId, projectId: request.params.projectId },
    { $pull: { dependencyIds: request.params.dependencyId } },
    { new: true },
  );
  if (!task) {
    sendError(response, 404, "NOT_FOUND", "Task not found");
    return;
  }
  response.json({ task });
}));

router.post("/:projectId/schedule/recalculate", requireProjectMember, asyncRoute(async (request, response) => {
  const parsed = z.object({
    triggerTaskId: z.string().refine(isValidObjectId),
    delayHours: z.number().min(0).max(8760).default(0),
  }).safeParse(request.body);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid schedule recalculation");
    return;
  }

  const project = await Project.findById(request.params.projectId);
  if (!project) {
    sendError(response, 404, "NOT_FOUND", "Project not found");
    return;
  }
  const taskDocuments = await Task.find({ projectId: request.params.projectId }).lean();
  const tasks = taskDocuments.map((task) => ({
    id: task._id.toString(),
    startAt: task.startAt,
    dueAt: task.dueAt,
    remainingHours: task.remainingHours,
    status: task.status,
    manuallyConstrained: task.manuallyConstrained,
    dependencyIds: task.dependencyIds.map((id) => id.toString()),
    assigneeIds: task.assigneeIds.map((id) => id.toString()),
    teamId: task.teamId?.toString() ?? null,
  }));

  try {
    const result = replanFromDelay(tasks, parsed.data.triggerTaskId, parsed.data.delayHours);
    const scheduleVersion = project.scheduleVersion + 1;
    const recipients = new Set<string>();
    for (const taskId of result.impactedTaskIds) {
      const task = taskDocuments.find((item) => item._id.toString() === taskId);
      if (!task) continue;
      for (const assigneeId of task.assigneeIds) recipients.add(assigneeId.toString());
    }
    recipients.add(project.managerId.toString());
    const teams = await Team.find({ _id: { $in: project.teamIds } }).select("managerId").lean();
    for (const team of teams) {
      if (team.managerId) recipients.add(team.managerId.toString());
    }

    const session = await Project.startSession();
    let planId: string | undefined;
    try {
      await session.withTransaction(async () => {
        const updatedProject = await Project.findOneAndUpdate(
          { _id: project._id, scheduleVersion: project.scheduleVersion },
          { $set: { scheduleVersion } },
          { new: true, session },
        );
        if (!updatedProject) throw new Error("Schedule changed concurrently; recalculate and retry");

        const [plan] = await SchedulePlan.create([{
          projectId: request.params.projectId,
          triggerTaskId: parsed.data.triggerTaskId,
          scheduleVersion,
          impactedTaskIds: result.impactedTaskIds,
          oldDates: result.oldDates,
          revisedDates: result.revisedDates,
          projectCompletionAt: result.projectCompletionAt ? new Date(result.projectCompletionAt) : null,
          assumptions: result.assumptions,
          status: "proposed",
          createdBy: request.auth?.userId,
        }], { session });
        if (!plan) throw new Error("Schedule plan was not created");
        planId = plan.id;

        const taskUpdates = taskDocuments.flatMap((task) => {
          const revised = result.revisedDates[task._id.toString()];
          if (!revised || revised.startAt === null || revised.dueAt === null) return [];
          const original = result.oldDates[task._id.toString()];
          if (original?.startAt === revised.startAt && original.dueAt === revised.dueAt) return [];
          return [{
            updateOne: {
              filter: { _id: task._id, projectId: request.params.projectId },
              update: {
                $set: {
                  startAt: new Date(revised.startAt),
                  dueAt: new Date(revised.dueAt),
                  scheduleVersion,
                },
              },
            },
          }];
        });
        if (taskUpdates.length > 0) await Task.bulkWrite(taskUpdates, { session });

        await ActivityEvent.create([{
          projectId: request.params.projectId,
          actorId: request.auth?.userId,
          type: "schedule.replanned",
          resourceType: "schedulePlan",
          resourceId: plan._id,
          metadata: {
            triggerTaskId: parsed.data.triggerTaskId,
            impactedTaskCount: result.impactedTaskIds.length,
            scheduleVersion,
          },
        }], { session });
        await OutboxEvent.create([{
          eventKey: `schedule-replanned:${project.id}:v${scheduleVersion}`,
          projectId: project._id,
          type: "schedule.replanned",
          resourceType: "schedulePlan",
          resourceId: plan._id,
          recipientIds: [...recipients],
          title: "Project schedule revised",
          message: `${result.impactedTaskIds.length} impacted task(s) require a revised schedule.`,
          status: "pending",
          attempts: 0,
          availableAt: new Date(),
          claimedAt: null,
          deliveredAt: null,
          lastError: null,
        }], { session });
      });
    } finally {
      await session.endSession();
    }

    const plan = planId ? await SchedulePlan.findById(planId).lean() : null;
    if (!plan) throw new Error("Committed schedule plan could not be loaded");

    response.status(201).json({ plan, impactedTaskCount: result.impactedTaskIds.length });
  } catch (error) {
    if (error instanceof ScheduleCycleError) {
      sendError(response, 400, "DEPENDENCY_CYCLE", error.message);
      return;
    }
    throw error;
  }
}));

router.get("/:projectId/schedule-plans/:planId", requireProjectMember, asyncRoute(async (request, response) => {
  if (!isValidObjectId(request.params.planId)) {
    sendError(response, 400, "INVALID_PLAN", "Schedule plan ID is invalid");
    return;
  }
  const plan = await SchedulePlan.findOne({
    _id: request.params.planId,
    projectId: request.params.projectId,
  }).lean();
  if (!plan) {
    sendError(response, 404, "NOT_FOUND", "Schedule plan not found");
    return;
  }
  response.json({ plan });
}));

export { router as projectWorkflowRouter };
