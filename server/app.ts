import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import express, { type ErrorRequestHandler, type Response } from "express";
import { chatRequestSchema } from "../shared/chat.ts";
import type { AuditStore } from "./audit.ts";
import type { Reply } from "./agent.ts";
import { can, type Authenticator, type Principal } from "./auth.ts";
import type { TaskService } from "./task-service.ts";
import { taskRouter } from "./tasks.ts";

interface AppDependencies {
  reply: Reply;
  tasks: TaskService;
  authenticator: Authenticator;
  audit: AuditStore;
}

function requestId(response: Response): string {
  return response.locals.requestId as string;
}

function principal(response: Response): Principal {
  return response.locals.principal as Principal;
}

export function createApp({ reply, tasks, authenticator, audit }: AppDependencies) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.use((request, response, next) => {
    const id = request.header("x-request-id")?.slice(0, 100) || randomUUID();
    response.locals.requestId = id;
    response.setHeader("X-Request-Id", id);
    next();
  });

  app.use("/api", (request, response, next) => {
    const actor = authenticator.authenticate(request.header("authorization"));
    if (!actor) {
      audit.record({
        requestId: requestId(response),
        actorId: "anonymous",
        action: "auth.login",
        result: "denied",
        reason: "invalid_or_missing_token",
      });
      return response.status(401).json({ error: "需要有效的访问令牌。" });
    }
    response.locals.principal = actor;
    next();
  });

  app.get("/api/session", (_request, response) => {
    const actor = principal(response);
    response.json({ principal: actor, localMode: authenticator.localMode });
  });

  app.post("/api/chat", async (request, response) => {
    const actor = principal(response);
    if (!can(actor, "chat:use")) {
      audit.record({
        requestId: requestId(response),
        actorId: actor.id,
        action: "chat.use",
        result: "denied",
        reason: "permission_denied",
      });
      return response.status(403).json({ error: "没有使用聊天功能的权限。" });
    }

    const input = chatRequestSchema.safeParse(request.body);
    if (!input.success) {
      return response.status(400).json({ error: "请提供对话记录，并以用户消息结尾。" });
    }
    const answer = await reply(input.data.messages, {
      principal: actor,
      requestId: requestId(response),
    });
    response.json({ reply: answer });
  });

  app.use("/api/tasks", taskRouter(tasks));
  app.get("/api/audit", (request, response) => {
    const actor = principal(response);
    if (!can(actor, "audit:read")) {
      audit.record({
        requestId: requestId(response),
        actorId: actor.id,
        action: "audit.read",
        result: "denied",
        reason: "permission_denied",
      });
      return response.status(403).json({ error: "没有读取审计日志的权限。" });
    }
    const requested = Number(request.query.limit);
    const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 500) : 100;
    audit.record({
      requestId: requestId(response),
      actorId: actor.id,
      action: "audit.read",
      result: "allowed",
    });
    response.json(audit.list(limit));
  });

  app.use("/api", (_req, response) => response.status(404).json({ error: "接口不存在。" }));
  app.use(handleApiError);

  app.use(express.static(resolve("public")));
  app.get("/assets/chat.js", (_req, response) => response.sendFile(resolve("dist/chat.js")));
  return app;
}

const handleApiError: ErrorRequestHandler = (error, _request, response, _next) => {
  if (error.name === "PermissionDeniedError") {
    return response.status(403).json({ error: error.message });
  }
  if (error.type === "entity.parse.failed") {
    return response.status(400).json({ error: "请求需要使用有效的 JSON。" });
  }
  if (error.type === "entity.too.large") {
    return response.status(413).json({ error: "对话太长，请刷新后开始新的对话。" });
  }
  console.error(error);
  response.status(500).json({ error: "服务暂时无法处理请求，请稍后重试。" });
};
