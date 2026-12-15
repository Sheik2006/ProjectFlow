import { model, models, Schema, Types, type Model } from "mongoose";
import {
  projectStatusSchema,
  userRoleSchema,
  type UserRole,
} from "@projectflow/shared";

interface UserRecord {
  email: string;
  displayName: string;
  passwordHash: string;
  disabledAt: Date | null;
}

interface WorkspaceRecord {
  name: string;
  ownerId: Types.ObjectId;
}

interface WorkspaceMembershipRecord {
  workspaceId: Types.ObjectId;
  userId: Types.ObjectId;
  role: UserRole;
}

interface TaskRecord {
  projectId: Types.ObjectId;
  teamId: Types.ObjectId | null;
  title: string;
  description: string;
  assigneeIds: Types.ObjectId[];
  priority: "low" | "medium" | "high" | "critical";
  status: "backlog" | "ready" | "in_progress" | "in_review" | "blocked" | "done";
  estimateHours: number;
  remainingHours: number;
  startAt: Date | null;
  dueAt: Date | null;
  dependencyIds: Types.ObjectId[];
  manuallyConstrained: boolean;
  scheduleVersion: number;
}

interface SchedulePlanRecord {
  projectId: Types.ObjectId;
  triggerTaskId: Types.ObjectId;
  scheduleVersion: number;
  impactedTaskIds: Types.ObjectId[];
  oldDates: Record<string, { startAt: string | null; dueAt: string | null }>;
  revisedDates: Record<string, { startAt: string | null; dueAt: string | null }>;
  projectCompletionAt: Date | null;
  assumptions: string[];
  status: "proposed" | "accepted" | "dismissed";
  createdBy: Types.ObjectId;
}

interface ActivityEventRecord {
  projectId: Types.ObjectId;
  actorId: Types.ObjectId;
  type: string;
  resourceType: string;
  resourceId: Types.ObjectId;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

interface NotificationRecord {
  recipientId: Types.ObjectId;
  projectId: Types.ObjectId;
  type: string;
  resourceType: string;
  resourceId: Types.ObjectId;
  title: string;
  message: string;
  readAt: Date | null;
  eventKey?: string;
}

interface OutboxEventRecord {
  eventKey: string;
  projectId: Types.ObjectId;
  type: string;
  resourceType: string;
  resourceId: Types.ObjectId;
  recipientIds: Types.ObjectId[];
  title: string;
  message: string;
  status: "pending" | "processing" | "delivered";
  attempts: number;
  availableAt: Date;
  claimedAt: Date | null;
  deliveredAt: Date | null;
  lastError: string | null;
}

interface AssetRecord {
  projectId: Types.ObjectId;
  taskId: Types.ObjectId | null;
  uploaderId: Types.ObjectId;
  storageKey: string;
  originalName: string;
  contentType: string;
  size: number;
  checksum: string;
  scanStatus: "pending" | "clean" | "quarantined";
}

interface DeliverableRecord {
  projectId: Types.ObjectId;
  taskId: Types.ObjectId | null;
  title: string;
  currentVersion: number;
  approvalStatus: "draft" | "in_review" | "approved" | "changes_requested" | "rejected";
  reviewerIds: Types.ObjectId[];
}

interface DeliverableVersionRecord {
  deliverableId: Types.ObjectId;
  version: number;
  assetId: Types.ObjectId;
  submitterId: Types.ObjectId;
  notes: string;
}

interface ReviewRecord {
  deliverableId: Types.ObjectId;
  version: number;
  reviewerId: Types.ObjectId;
  decision: "pending" | "approved" | "changes_requested" | "rejected";
  feedback: string;
  decidedAt: Date | null;
}

interface ProjectMembershipRecord {
  projectId: Types.ObjectId;
  userId: Types.ObjectId;
  role: UserRole;
}

interface ProjectRecord {
  workspaceId: Types.ObjectId;
  clientId: Types.ObjectId | null;
  name: string;
  description: string;
  managerId: Types.ObjectId;
  teamIds: Types.ObjectId[];
  status: "planning" | "active" | "on_hold" | "completed" | "archived";
  startAt: Date | null;
  dueAt: Date | null;
  timezone: string;
  scheduleVersion: number;
}

interface TeamRecord {
  workspaceId: Types.ObjectId;
  name: string;
  managerId: Types.ObjectId | null;
  memberIds: Types.ObjectId[];
  weeklyCapacityHours: number;
}

const userSchema = new Schema<UserRecord>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    displayName: { type: String, required: true, trim: true, maxlength: 120 },
    passwordHash: { type: String, required: true, select: false },
    disabledAt: { type: Date, default: null },
  },
  { timestamps: true },
);

const sessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    refreshTokenHash: { type: String, required: true, unique: true, select: false },
    expiresAt: { type: Date, required: true, expires: 0 },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

const workspaceSchema = new Schema<WorkspaceRecord>(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  },
  { timestamps: true },
);

const membershipSchema = new Schema<WorkspaceMembershipRecord>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String, enum: userRoleSchema.options, required: true },
  },
  { timestamps: true },
);
membershipSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });

const projectMembershipSchema = new Schema<ProjectMembershipRecord>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String, enum: userRoleSchema.options, required: true },
  },
  { timestamps: true },
);
projectMembershipSchema.index({ projectId: 1, userId: 1 }, { unique: true });

const clientSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    contacts: [{ name: String, email: String }],
  },
  { timestamps: true },
);

const teamSchema = new Schema<TeamRecord>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    managerId: { type: Schema.Types.ObjectId, ref: "User" },
    memberIds: [{ type: Schema.Types.ObjectId, ref: "User" }],
    weeklyCapacityHours: { type: Number, min: 0, default: 40 },
  },
  { timestamps: true },
);
teamSchema.index({ workspaceId: 1, name: 1 }, { unique: true });

const projectSchema = new Schema<ProjectRecord>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: "Client" },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, maxlength: 10_000 },
    managerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    teamIds: [{ type: Schema.Types.ObjectId, ref: "Team" }],
    status: { type: String, enum: projectStatusSchema.options, default: "planning" },
    startAt: Date,
    dueAt: Date,
    timezone: { type: String, default: "UTC" },
    scheduleVersion: { type: Number, min: 0, default: 0 },
  },
  { timestamps: true },
);
projectSchema.index({ workspaceId: 1, name: 1 });

const taskSchema = new Schema<TaskRecord>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    teamId: { type: Schema.Types.ObjectId, ref: "Team", default: null },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, maxlength: 10_000, default: "" },
    assigneeIds: [{ type: Schema.Types.ObjectId, ref: "User" }],
    priority: { type: String, enum: ["low", "medium", "high", "critical"], default: "medium" },
    status: { type: String, enum: ["backlog", "ready", "in_progress", "in_review", "blocked", "done"], default: "backlog" },
    estimateHours: { type: Number, min: 0, default: 0 },
    remainingHours: { type: Number, min: 0, default: 0 },
    startAt: { type: Date, default: null },
    dueAt: { type: Date, default: null },
    dependencyIds: [{ type: Schema.Types.ObjectId, ref: "Task" }],
    manuallyConstrained: { type: Boolean, default: false },
    scheduleVersion: { type: Number, min: 0, default: 0 },
  },
  { timestamps: true },
);
taskSchema.index({ projectId: 1, status: 1, dueAt: 1 });
taskSchema.index({ projectId: 1, assigneeIds: 1 });

const schedulePlanSchema = new Schema<SchedulePlanRecord>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    triggerTaskId: { type: Schema.Types.ObjectId, ref: "Task", required: true },
    scheduleVersion: { type: Number, required: true },
    impactedTaskIds: [{ type: Schema.Types.ObjectId, ref: "Task" }],
    oldDates: { type: Schema.Types.Mixed, required: true },
    revisedDates: { type: Schema.Types.Mixed, required: true },
    projectCompletionAt: { type: Date, default: null },
    assumptions: [{ type: String }],
    status: { type: String, enum: ["proposed", "accepted", "dismissed"], default: "proposed" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);
schedulePlanSchema.index({ projectId: 1, scheduleVersion: -1 });

const activityEventSchema = new Schema<ActivityEventRecord>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    actorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, required: true },
    resourceType: { type: String, required: true },
    resourceId: { type: Schema.Types.ObjectId, required: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
);

const notificationSchema = new Schema<NotificationRecord>(
  {
    recipientId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    type: { type: String, required: true },
    resourceType: { type: String, required: true },
    resourceId: { type: Schema.Types.ObjectId, required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    readAt: { type: Date, default: null },
  },
  { timestamps: true },
);
notificationSchema.index({ recipientId: 1, createdAt: -1, readAt: 1 });
notificationSchema.index(
  { recipientId: 1, eventKey: 1 },
  { unique: true, partialFilterExpression: { eventKey: { $exists: true } } },
);
notificationSchema.add({ eventKey: { type: String } });

const outboxEventSchema = new Schema<OutboxEventRecord>(
  {
    eventKey: { type: String, required: true, unique: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    type: { type: String, required: true },
    resourceType: { type: String, required: true },
    resourceId: { type: Schema.Types.ObjectId, required: true },
    recipientIds: [{ type: Schema.Types.ObjectId, ref: "User" }],
    title: { type: String, required: true },
    message: { type: String, required: true },
    status: { type: String, enum: ["pending", "processing", "delivered"], default: "pending", index: true },
    attempts: { type: Number, min: 0, default: 0 },
    availableAt: { type: Date, default: Date.now, index: true },
    claimedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    lastError: { type: String, default: null },
  },
  { timestamps: true },
);
outboxEventSchema.index({ status: 1, availableAt: 1 });

const assetSchema = new Schema<AssetRecord>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    taskId: { type: Schema.Types.ObjectId, ref: "Task", default: null },
    uploaderId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    storageKey: { type: String, required: true, unique: true },
    originalName: { type: String, required: true, maxlength: 255 },
    contentType: { type: String, required: true },
    size: { type: Number, required: true, min: 0 },
    checksum: { type: String, required: true },
    scanStatus: { type: String, enum: ["pending", "clean", "quarantined"], default: "pending" },
  },
  { timestamps: true },
);
assetSchema.index({ projectId: 1, createdAt: -1 });

const deliverableSchema = new Schema<DeliverableRecord>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    taskId: { type: Schema.Types.ObjectId, ref: "Task", default: null },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    currentVersion: { type: Number, default: 0, min: 0 },
    approvalStatus: {
      type: String,
      enum: ["draft", "in_review", "approved", "changes_requested", "rejected"],
      default: "draft",
    },
    reviewerIds: [{ type: Schema.Types.ObjectId, ref: "User" }],
  },
  { timestamps: true },
);

const deliverableVersionSchema = new Schema<DeliverableVersionRecord>(
  {
    deliverableId: { type: Schema.Types.ObjectId, ref: "Deliverable", required: true, index: true },
    version: { type: Number, required: true, min: 1 },
    assetId: { type: Schema.Types.ObjectId, ref: "Asset", required: true },
    submitterId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    notes: { type: String, maxlength: 10_000, default: "" },
  },
  { timestamps: true },
);
deliverableVersionSchema.index({ deliverableId: 1, version: 1 }, { unique: true });

const reviewSchema = new Schema<ReviewRecord>(
  {
    deliverableId: { type: Schema.Types.ObjectId, ref: "Deliverable", required: true, index: true },
    version: { type: Number, required: true },
    reviewerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    decision: {
      type: String,
      enum: ["pending", "approved", "changes_requested", "rejected"],
      default: "pending",
    },
    feedback: { type: String, maxlength: 10_000, default: "" },
    decidedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
reviewSchema.index({ reviewerId: 1, decision: 1, createdAt: -1 });

export const User: Model<UserRecord> = models.User ?? model<UserRecord>("User", userSchema);
export const Session = models.Session ?? model("Session", sessionSchema);
export const Workspace: Model<WorkspaceRecord> =
  models.Workspace ?? model<WorkspaceRecord>("Workspace", workspaceSchema);
export const WorkspaceMembership: Model<WorkspaceMembershipRecord> =
  models.WorkspaceMembership ??
  model<WorkspaceMembershipRecord>("WorkspaceMembership", membershipSchema);
export const ProjectMembership: Model<ProjectMembershipRecord> =
  models.ProjectMembership ??
  model<ProjectMembershipRecord>("ProjectMembership", projectMembershipSchema);
export const Client = models.Client ?? model("Client", clientSchema);
export const Team: Model<TeamRecord> = models.Team ?? model<TeamRecord>("Team", teamSchema);
export const Project: Model<ProjectRecord> =
  models.Project ?? model<ProjectRecord>("Project", projectSchema);
export const Task: Model<TaskRecord> =
  models.Task ?? model<TaskRecord>("Task", taskSchema);
export const SchedulePlan: Model<SchedulePlanRecord> =
  models.SchedulePlan ?? model<SchedulePlanRecord>("SchedulePlan", schedulePlanSchema);
export const ActivityEvent: Model<ActivityEventRecord> =
  models.ActivityEvent ?? model<ActivityEventRecord>("ActivityEvent", activityEventSchema);
export const Notification: Model<NotificationRecord> =
  models.Notification ?? model<NotificationRecord>("Notification", notificationSchema);
export const OutboxEvent: Model<OutboxEventRecord> =
  models.OutboxEvent ?? model<OutboxEventRecord>("OutboxEvent", outboxEventSchema);
export const Asset: Model<AssetRecord> =
  models.Asset ?? model<AssetRecord>("Asset", assetSchema);
export const Deliverable: Model<DeliverableRecord> =
  models.Deliverable ?? model<DeliverableRecord>("Deliverable", deliverableSchema);
export const DeliverableVersion: Model<DeliverableVersionRecord> =
  models.DeliverableVersion ??
  model<DeliverableVersionRecord>("DeliverableVersion", deliverableVersionSchema);
export const Review: Model<ReviewRecord> =
  models.Review ?? model<ReviewRecord>("Review", reviewSchema);

export type Id = Types.ObjectId;
