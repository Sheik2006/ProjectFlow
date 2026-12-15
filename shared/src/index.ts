import { z } from "zod";

export const userRoleSchema = z.enum([
  "workspace_owner",
  "workspace_admin",
  "project_manager",
  "team_member",
  "client_reviewer",
]);

export const projectStatusSchema = z.enum([
  "planning",
  "active",
  "on_hold",
  "completed",
  "archived",
]);

export const taskPrioritySchema = z.enum(["low", "medium", "high", "critical"]);

export const taskStatusSchema = z.enum([
  "backlog",
  "ready",
  "in_progress",
  "in_review",
  "blocked",
  "done",
]);

export const createTaskInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10_000).optional(),
  priority: taskPrioritySchema.default("medium"),
  status: taskStatusSchema.default("backlog"),
  assigneeIds: z.array(z.string().min(1)).max(50).default([]),
  estimateHours: z.number().nonnegative().max(100_000).optional(),
  startAt: z.coerce.date().optional(),
  dueAt: z.coerce.date().optional(),
  dependencyIds: z.array(z.string().min(1)).max(500).default([]),
});

export type UserRole = z.infer<typeof userRoleSchema>;
export type ProjectStatus = z.infer<typeof projectStatusSchema>;
export type TaskPriority = z.infer<typeof taskPrioritySchema>;
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type CreateTaskInput = z.infer<typeof createTaskInputSchema>;
