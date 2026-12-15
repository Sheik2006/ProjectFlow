import type { NextFunction, Request, Response } from "express";
import { WorkspaceMembership } from "../models/schemas.js";
import { sendError } from "./auth.js";

const workspaceAdministrators = new Set(["workspace_owner", "workspace_admin"]);

export async function requireWorkspaceRole(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  try {
    if (!request.auth) {
      sendError(response, 401, "UNAUTHENTICATED", "Sign in required");
      return;
    }
    const workspaceId = request.params.workspaceId;
    if (!workspaceId) {
      sendError(response, 400, "INVALID_WORKSPACE", "Workspace ID is required");
      return;
    }
    const membership = await WorkspaceMembership.findOne({
      workspaceId,
      userId: request.auth.userId,
    }).lean();
    if (!membership) {
      sendError(response, 403, "FORBIDDEN", "Workspace access denied");
      return;
    }
    response.locals.workspaceRole = membership.role;
    next();
  } catch (error) {
    next(error);
  }
}

export function requireWorkspaceAdmin(
  _request: Request,
  response: Response,
  next: NextFunction,
) {
  const role = response.locals.workspaceRole;
  if (typeof role !== "string" || !workspaceAdministrators.has(role)) {
    sendError(response, 403, "FORBIDDEN", "Workspace administrator permission required");
    return;
  }
  next();
}
