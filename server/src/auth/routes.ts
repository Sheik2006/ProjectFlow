import { Router, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { createAccessToken, createRefreshToken, hashPassword, hashRefreshToken, verifyPassword } from "./crypto.js";
import { env } from "../config/env.js";
import { requireAuth, sendError } from "../middleware/auth.js";
import { Session, User, Workspace, WorkspaceMembership } from "../models/schemas.js";

const authRouter = Router();
const credentialsSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(12).max(128),
});
const registerSchema = credentialsSchema.extend({
  displayName: z.string().trim().min(1).max(120),
  workspaceName: z.string().trim().min(1).max(160),
});

function cookieValue(request: Request, name: string) {
  const cookieHeader = request.header("cookie") ?? "";
  const cookie = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : undefined;
}

function setRefreshCookie(response: Response, token: string) {
  response.cookie("refresh_token", token, {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/v1/auth",
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(response: Response) {
  response.clearCookie("refresh_token", {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/v1/auth",
  });
}

authRouter.post("/register", async (request, response, next) => {
  const parsed = registerSchema.safeParse(request.body);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid registration details");
    return;
  }
  try {
    const email = parsed.data.email.toLowerCase();
    if (await User.exists({ email })) {
      sendError(response, 409, "EMAIL_IN_USE", "An account with that email already exists");
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const user = new User({ email, displayName: parsed.data.displayName, passwordHash });
    const workspace = new Workspace({ name: parsed.data.workspaceName, ownerId: user._id });
    const membership = new WorkspaceMembership({
      workspaceId: workspace._id,
      userId: user._id,
      role: "workspace_owner",
    });
    const session = await User.startSession();
    try {
      await session.withTransaction(async () => {
        await user.save({ session });
        await workspace.save({ session });
        await membership.save({ session });
      });
    } finally {
      await session.endSession();
    }

    const refreshToken = createRefreshToken();
    await Session.create({
      userId: user._id,
      refreshTokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
    });
    setRefreshCookie(response, refreshToken);
    response.status(201).json({
      accessToken: createAccessToken(user.id),
      user: { id: user.id, email: user.email, displayName: user.displayName },
      workspace: { id: workspace.id, name: workspace.name, role: "workspace_owner" },
    });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/login", async (request, response, next) => {
  const parsed = credentialsSchema.safeParse(request.body);
  if (!parsed.success) {
    sendError(response, 400, "VALIDATION_ERROR", "Invalid sign-in details");
    return;
  }
  try {
    const user = await User.findOne({ email: parsed.data.email.toLowerCase() })
      .select("+passwordHash");
    if (!user || user.disabledAt || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      sendError(response, 401, "INVALID_CREDENTIALS", "Email or password is incorrect");
      return;
    }

    const refreshToken = createRefreshToken();
    await Session.create({
      userId: user._id,
      refreshTokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
    });
    setRefreshCookie(response, refreshToken);
    response.json({
      accessToken: createAccessToken(user.id),
      user: { id: user.id, email: user.email, displayName: user.displayName },
    });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/refresh", async (request, response, next) => {
  const currentToken = cookieValue(request, "refresh_token");
  if (!currentToken) {
    sendError(response, 401, "UNAUTHENTICATED", "Refresh session is required");
    return;
  }
  try {
    const nextToken = createRefreshToken();
    const session = await Session.findOneAndUpdate(
      {
        refreshTokenHash: hashRefreshToken(currentToken),
        revokedAt: null,
        expiresAt: { $gt: new Date() },
      },
      { $set: { refreshTokenHash: hashRefreshToken(nextToken) } },
      { new: true },
    );
    if (!session) {
      clearRefreshCookie(response);
      sendError(response, 401, "UNAUTHENTICATED", "Refresh session is invalid or expired");
      return;
    }
    const user = await User.findOne({ _id: session.userId, disabledAt: null });
    if (!user) {
      await Session.updateOne({ _id: session._id }, { $set: { revokedAt: new Date() } });
      clearRefreshCookie(response);
      sendError(response, 401, "UNAUTHENTICATED", "Account is unavailable");
      return;
    }
    setRefreshCookie(response, nextToken);
    response.json({ accessToken: createAccessToken(user.id) });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/logout", async (request, response, next) => {
  const token = cookieValue(request, "refresh_token");
  try {
    if (token) {
      await Session.updateOne(
        { refreshTokenHash: hashRefreshToken(token), revokedAt: null },
        { $set: { revokedAt: new Date() } },
      );
    }
    clearRefreshCookie(response);
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

authRouter.get("/me", requireAuth, async (request, response, next) => {
  try {
    const user = await User.findOne({ _id: request.auth?.userId, disabledAt: null }).lean();
    if (!user) {
      sendError(response, 401, "UNAUTHENTICATED", "Account is unavailable");
      return;
    }
    const memberships = await WorkspaceMembership.find({ userId: user._id })
      .populate<{ workspaceId: { _id: Types.ObjectId; name: string } }>(
        "workspaceId",
        "name",
      )
      .lean();
    response.json({
      user: { id: user._id.toString(), email: user.email, displayName: user.displayName },
      workspaces: memberships.flatMap((membership) => {
        const workspace = membership.workspaceId;
        if (!workspace) return [];
        return [{
          id: workspace._id.toString(),
          name: workspace.name,
          role: membership.role,
        }];
      }),
    });
  } catch (error) {
    next(error);
  }
});

export { authRouter };
