import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  Router,
  default as express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import { isValidObjectId } from "mongoose";
import { z } from "zod";
import { MalwareDetectedError, scanAsset } from "./scanner.js";
import { env } from "../config/env.js";
import { requireAuth, sendError } from "../middleware/auth.js";
import {
  ActivityEvent,
  Asset,
  Deliverable,
  DeliverableVersion,
  Notification,
  OutboxEvent,
  Project,
  ProjectMembership,
  Review,
  Task,
  User,
} from "../models/schemas.js";

const router = Router();
const storageRoot = resolve(env.ASSET_STORAGE_DIR);
const allowedTypes = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/plain",
  "application/zip",
]);

type AsyncHandler = (request: Request, response: Response, next: NextFunction) => Promise<unknown>;
function asyncRoute(handler: AsyncHandler): RequestHandler {
  return (request, response, next): void => {
    void handler(request, response, next).catch(next);
  };
}

async function memberProject(request: Request, response: Response) {
  const projectId = request.params.projectId;
  if (typeof projectId !== "string") {
    sendError(response, 400, "INVALID_PROJECT", "Project ID is invalid");
    return false;
  }
  return authorizeProject(projectId, request.auth?.userId, response);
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
  const member = await ProjectMembership.exists({ projectId, userId });
  if (!member && project.managerId.toString() !== userId) {
    sendError(response, 403, "FORBIDDEN", "Project access denied");
    return false;
  }
  return true;
}

router.use(requireAuth);

router.post(
  "/:projectId/assets",
  (request, response, next) => {
    if (!request.is("application/octet-stream")) {
      sendError(response, 415, "UNSUPPORTED_MEDIA_TYPE", "Upload as application/octet-stream");
      return;
    }
    next();
  },
  express.raw({ type: "application/octet-stream", limit: "20mb" }),
  asyncRoute(async (request, response) => {
    if (!(await memberProject(request, response))) return;
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
      sendError(response, 400, "EMPTY_FILE", "Upload body must contain a file");
      return;
    }
    const originalName = basename(request.header("x-file-name") ?? "upload")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .slice(0, 255);
    const contentType = (request.header("x-file-content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (!contentType || !allowedTypes.has(contentType)) {
      sendError(response, 415, "UNSUPPORTED_FILE_TYPE", "This file type is not allowed");
      return;
    }
    try {
      await scanAsset(request.body);
    } catch (error) {
      if (error instanceof MalwareDetectedError) {
        sendError(response, 422, "MALWARE_DETECTED", error.message);
      } else {
        console.error("Asset scanning failed", error);
        sendError(response, 503, "SCANNER_UNAVAILABLE", "Asset scanning is temporarily unavailable");
      }
      return;
    }
    const storageKey = randomUUID();
    await mkdir(storageRoot, { recursive: true });
    const target = join(storageRoot, storageKey);
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const output = createWriteStream(target, { flags: "wx" });
      output.once("error", rejectWrite);
      output.once("finish", resolveWrite);
      output.end(request.body);
    });
    const session = await Asset.startSession();
    try {
      let assetId: string | undefined;
      await session.withTransaction(async () => {
        const [asset] = await Asset.create([{
          projectId: request.params.projectId,
          taskId: null,
          uploaderId: request.auth?.userId,
          storageKey,
          originalName,
          contentType,
          size: request.body.length,
          checksum: createHash("sha256").update(request.body).digest("hex"),
          scanStatus: "clean",
        }], { session });
        if (!asset) throw new Error("Asset record was not created");
        assetId = asset.id;
        const project = await Project.findById(request.params.projectId).session(session).lean();
        if (!project) throw new Error("Project was not found during asset upload");
        const memberships = await ProjectMembership.find({ projectId: project._id })
          .distinct("userId")
          .session(session);
        const recipients = [...new Set([project.managerId.toString(), ...memberships.map((id) => id.toString())])];
        await ActivityEvent.create([{
          projectId: project._id,
          actorId: request.auth?.userId,
          type: "asset.uploaded",
          resourceType: "asset",
          resourceId: asset._id,
          metadata: { originalName, size: asset.size },
        }], { session });
        await OutboxEvent.create([{
          eventKey: `asset-uploaded:${asset.id}`,
          projectId: project._id,
          type: "asset.uploaded",
          resourceType: "asset",
          resourceId: asset._id,
          recipientIds: recipients,
          title: "Project asset uploaded",
          message: `${originalName} was added to the project.`,
          status: "pending",
          attempts: 0,
          availableAt: new Date(),
          claimedAt: null,
          deliveredAt: null,
          lastError: null,
        }], { session });
      });
      const asset = assetId ? await Asset.findById(assetId).lean() : null;
      if (!asset) throw new Error("Committed asset record could not be loaded");
      response.status(201).json({ asset });
    } catch (error) {
      await unlink(target);
      throw error;
    } finally {
      await session.endSession();
    }
  }),
);

router.get("/:projectId/assets", asyncRoute(async (request, response) => {
  if (!(await memberProject(request, response))) return;
  const assets = await Asset.find({ projectId: request.params.projectId }).sort({ createdAt: -1 }).lean();
  response.json({ assets });
}));

router.get("/assets/:assetId/download", asyncRoute(async (request, response, next) => {
  if (!isValidObjectId(request.params.assetId)) {
    sendError(response, 400, "INVALID_ASSET", "Asset ID is invalid");
    return;
  }
  const asset = await Asset.findById(request.params.assetId).lean();
  if (!asset) {
    sendError(response, 404, "NOT_FOUND", "Asset not found");
    return;
  }
  if (asset.scanStatus !== "clean") {
    sendError(response, 423, "ASSET_UNAVAILABLE", "Asset is not available until security scanning completes");
    return;
  }
  if (!(await authorizeProject(asset.projectId.toString(), request.auth?.userId, response))) return;
  const path = resolve(storageRoot, asset.storageKey);
  if (resolve(storageRoot, asset.storageKey) !== path || basename(path) !== asset.storageKey) {
    sendError(response, 400, "INVALID_ASSET", "Asset storage key is invalid");
    return;
  }
  const fileInfo = await stat(path);
  if (fileInfo.size !== asset.size) {
    sendError(response, 500, "ASSET_INTEGRITY_ERROR", "Stored asset size does not match metadata");
    return;
  }
  response.setHeader("Content-Type", asset.contentType);
  response.setHeader("Content-Length", asset.size);
  response.setHeader("Content-Disposition", `attachment; filename="${asset.originalName.replace(/["\\]/g, "_")}"`);
  response.setHeader("X-Content-Type-Options", "nosniff");
  const stream = createReadStream(path);
  stream.on("error", next);
  stream.pipe(response);
}));

const deliverableSchema = z.object({
  title: z.string().trim().min(1).max(200),
  taskId: z.string().refine(isValidObjectId).nullable().default(null),
  reviewerIds: z.array(z.string().refine(isValidObjectId)).max(50).default([]),
});

router.post("/:projectId/deliverables", asyncRoute(async (request, response) => {
  if (!(await memberProject(request, response))) return;
  const parsed = deliverableSchema.safeParse(request.body);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid deliverable details");
    return;
  }
  const project = await Project.findById(request.params.projectId).lean();
  if (!project) {
    sendError(response, 404, "NOT_FOUND", "Project not found");
    return;
  }
  if (parsed.data.taskId && !(await Task.exists({
    _id: parsed.data.taskId,
    projectId: request.params.projectId,
  }))) {
    sendError(response, 400, "INVALID_TASK", "Deliverable task must belong to this project");
    return;
  }
  const activeReviewerCount = await User.countDocuments({
    _id: { $in: parsed.data.reviewerIds },
    disabledAt: null,
  });
  const projectReviewerIds = await ProjectMembership.find({
    projectId: request.params.projectId,
    userId: { $in: parsed.data.reviewerIds },
  }).distinct("userId");
  const authorizedReviewers = new Set([
    ...projectReviewerIds.map((id) => id.toString()),
    project.managerId.toString(),
  ]);
  if (
    activeReviewerCount !== parsed.data.reviewerIds.length ||
    parsed.data.reviewerIds.some((reviewerId) => !authorizedReviewers.has(reviewerId))
  ) {
    sendError(response, 400, "INVALID_REVIEWERS", "Reviewers must be active project members");
    return;
  }
  const deliverable = await Deliverable.create({
    ...parsed.data,
    projectId: request.params.projectId,
  });
  response.status(201).json({ deliverable });
}));

router.get("/:projectId/deliverables", asyncRoute(async (request, response) => {
  if (!(await memberProject(request, response))) return;
  const deliverables = await Deliverable.find({ projectId: request.params.projectId }).sort({ updatedAt: -1 }).lean();
  response.json({ deliverables });
}));

router.post("/:projectId/deliverables/:deliverableId/versions", asyncRoute(async (request, response) => {
  if (!(await memberProject(request, response))) return;
  const parsed = z.object({
    assetId: z.string().refine(isValidObjectId),
    notes: z.string().max(10_000).default(""),
    submitForReview: z.boolean().default(false),
  }).safeParse(request.body);
  if (!parsed.success || !isValidObjectId(request.params.deliverableId)) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid deliverable version details");
    return;
  }
  const deliverable = await Deliverable.findOne({
    _id: request.params.deliverableId,
    projectId: request.params.projectId,
  });
  if (!deliverable) {
    sendError(response, 404, "NOT_FOUND", "Deliverable not found");
    return;
  }
  if (parsed.data.submitForReview && deliverable.reviewerIds.length === 0) {
    sendError(response, 400, "NO_REVIEWERS", "At least one reviewer must be assigned before submission");
    return;
  }
  if (!(await Asset.exists({
    _id: parsed.data.assetId,
    projectId: request.params.projectId,
    scanStatus: "clean",
  }))) {
    sendError(response, 400, "INVALID_ASSET", "Asset must belong to this project");
    return;
  }
  const session = await Deliverable.startSession();
  try {
    let version = 0;
    await session.withTransaction(async () => {
      const currentDeliverable = await Deliverable.findOneAndUpdate(
        {
          _id: deliverable._id,
          projectId: request.params.projectId,
          currentVersion: deliverable.currentVersion,
        },
        {
          $inc: { currentVersion: 1 },
          $set: { approvalStatus: parsed.data.submitForReview ? "in_review" : "draft" },
        },
        { new: true, session },
      );
      if (!currentDeliverable) throw new Error("Deliverable version changed concurrently; retry the request");
      version = currentDeliverable.currentVersion;
      await DeliverableVersion.create([{
        deliverableId: currentDeliverable._id,
        version,
        assetId: parsed.data.assetId,
        submitterId: request.auth?.userId,
        notes: parsed.data.notes,
      }], { session });
      if (parsed.data.submitForReview) {
        const reviewerRows = currentDeliverable.reviewerIds.map((reviewerId) => ({
          deliverableId: currentDeliverable._id,
          version,
          reviewerId,
          decision: "pending" as const,
          feedback: "",
          decidedAt: null,
        }));
        await Review.insertMany(reviewerRows, { session });
        await ActivityEvent.create([{
          projectId: request.params.projectId,
          actorId: request.auth?.userId,
          type: "deliverable.submitted_for_review",
          resourceType: "deliverable",
          resourceId: currentDeliverable._id,
          metadata: { version },
        }], { session });
        await OutboxEvent.create([{
          eventKey: `review-requested:${currentDeliverable.id}:v${version}`,
          projectId: request.params.projectId,
          type: "review.requested",
          resourceType: "deliverable",
          resourceId: currentDeliverable._id,
          recipientIds: currentDeliverable.reviewerIds,
          title: "Deliverable ready for review",
          message: `${currentDeliverable.title} version ${version} is awaiting review.`,
          status: "pending",
          attempts: 0,
          availableAt: new Date(),
          claimedAt: null,
          deliveredAt: null,
          lastError: null,
        }], { session });
      }
    });
    const [versionRecord, updatedDeliverable] = await Promise.all([
      DeliverableVersion.findOne({ deliverableId: deliverable._id, version }).lean(),
      Deliverable.findById(deliverable._id).lean(),
    ]);
    response.status(201).json({ version: versionRecord, deliverable: updatedDeliverable });
  } finally {
    await session.endSession();
  }
}));

router.get("/:projectId/deliverables/:deliverableId/versions", asyncRoute(async (request, response) => {
  if (!(await memberProject(request, response))) return;
  const versions = await DeliverableVersion.find({ deliverableId: request.params.deliverableId })
    .sort({ version: -1 })
    .lean();
  response.json({ versions });
}));

const reviewDecisionSchema = z.object({
  decision: z.enum(["approved", "changes_requested", "rejected"]),
  feedback: z.string().trim().min(1).max(10_000),
});

router.get("/:projectId/reviews", asyncRoute(async (request, response) => {
  if (!(await memberProject(request, response))) return;
  const projectDeliverableIds = await Deliverable.find({ projectId: request.params.projectId }).distinct("_id");
  const reviews = await Review.find({ deliverableId: { $in: projectDeliverableIds } })
    .populate({ path: "deliverableId", select: "title projectId" })
    .sort({ createdAt: -1 })
    .lean();
  response.json({ reviews: reviews.filter((review) => review.deliverableId !== null) });
}));

router.post("/:projectId/reviews/:reviewId/decision", asyncRoute(async (request, response) => {
  if (!(await memberProject(request, response))) return;
  const parsed = reviewDecisionSchema.safeParse(request.body);
  if (!parsed.success || !isValidObjectId(request.params.reviewId)) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid review decision");
    return;
  }
  const review = await Review.findOne({
    _id: request.params.reviewId,
    reviewerId: request.auth?.userId,
    decision: "pending",
  });
  if (!review) {
    sendError(response, 404, "REVIEW_NOT_FOUND", "Pending review not found");
    return;
  }
  const deliverable = await Deliverable.findOne({
    _id: review.deliverableId,
    projectId: request.params.projectId,
  });
  if (!deliverable) {
    sendError(response, 404, "DELIVERABLE_NOT_FOUND", "Deliverable not found");
    return;
  }
  const session = await Review.startSession();
  try {
    await session.withTransaction(async () => {
      const updatedReview = await Review.findOneAndUpdate(
        { _id: review._id, decision: "pending" },
        {
          $set: {
            decision: parsed.data.decision,
            feedback: parsed.data.feedback,
            decidedAt: new Date(),
          },
        },
        { new: true, session },
      );
      if (!updatedReview) throw new Error("Review was already decided");

      const pendingCount = await Review.countDocuments({
        deliverableId: deliverable._id,
        version: review.version,
        decision: "pending",
      }).session(session);
      const rejectedCount = await Review.countDocuments({
        deliverableId: deliverable._id,
        version: review.version,
        decision: "rejected",
      }).session(session);
      const changesRequestedCount = await Review.countDocuments({
        deliverableId: deliverable._id,
        version: review.version,
        decision: "changes_requested",
      }).session(session);
      const decision = rejectedCount > 0
        ? "rejected"
        : changesRequestedCount > 0
          ? "changes_requested"
          : pendingCount > 0
            ? "in_review"
            : "approved";
      await Deliverable.updateOne(
        { _id: deliverable._id, projectId: request.params.projectId },
        { $set: { approvalStatus: decision } },
        { session },
      );
      const versionRecord = await DeliverableVersion.findOne({
        deliverableId: deliverable._id,
        version: review.version,
      }).session(session);
      if (!versionRecord) throw new Error("Deliverable version was not found");
      await ActivityEvent.create([{
        projectId: deliverable.projectId,
        actorId: request.auth?.userId,
        type: "review.decided",
        resourceType: "review",
        resourceId: updatedReview._id,
        metadata: { decision: parsed.data.decision, version: review.version },
      }], { session });
      await OutboxEvent.create([{
        eventKey: `review-decision:${updatedReview.id}`,
        projectId: deliverable.projectId,
        type: "review.updated",
        resourceType: "deliverable",
        resourceId: deliverable._id,
        recipientIds: [versionRecord.submitterId],
        title: "Review decision recorded",
        message: `Version ${review.version} was ${parsed.data.decision}: ${parsed.data.feedback}`,
        status: "pending",
        attempts: 0,
        availableAt: new Date(),
        claimedAt: null,
        deliveredAt: null,
        lastError: null,
      }], { session });
    });
    const [updatedReview, updatedDeliverable] = await Promise.all([
      Review.findById(review._id).lean(),
      Deliverable.findById(deliverable._id).lean(),
    ]);
    response.json({ review: updatedReview, deliverable: updatedDeliverable });
  } finally {
    await session.endSession();
  }
}));

export { router as assetReviewRouter };
