import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { z } from "zod";
import type { AuditStore } from "./audit.ts";
import { can, PermissionDeniedError, type Permission, type Principal } from "./auth.ts";
import type { MemoryStore } from "./memory.ts";
import type { OperationContext, TaskService } from "./task-service.ts";

const listTasksArgs = z.object({
  includeDone: z.boolean().optional().default(true),
});

const createTaskArgs = z.object({
  title: z.string().trim().min(1).max(200),
});

const updateTaskArgs = z
  .object({
    id: z.string().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    done: z.boolean().optional(),
  })
  .refine((value) => value.title !== undefined || value.done !== undefined);

const deleteTaskArgs = z.object({
  id: z.string().min(1),
});

const rememberMemoryArgs = z.object({
  kind: z.enum(["fact", "preference"]),
  content: z.string().trim().min(1).max(200),
});

export const toolDefinitions: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "list_tasks",
      description: "查看用户当前的所有待办任务。需要修改或删除任务前，先用它找到真实任务 ID。",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          includeDone: {
            type: "boolean",
            description: "是否包含已完成任务，默认 true。",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_task",
      description: "创建一条未完成待办。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_task",
      description: "按任务 ID 修改标题或完成状态。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "string" },
          title: { type: "string", minLength: 1, maxLength: 200 },
          done: { type: "boolean" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_task",
      description: "按任务 ID 删除一条任务。删除前必须确认目标明确。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remember_memory",
      description: "记住用户明确要求长期保存的事实或偏好，不要自动保存临时任务信息。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "content"],
        properties: {
          kind: { type: "string", enum: ["fact", "preference"] },
          content: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  },
];

const toolPermissions: Record<string, Permission> = {
  list_tasks: "task:read",
  create_task: "task:create",
  update_task: "task:update",
  delete_task: "task:delete",
  remember_memory: "memory:write",
};

export function toolsForPrincipal(principal: Principal): ChatCompletionTool[] {
  return toolDefinitions.filter((tool) => {
    if (tool.type !== "function") return false;
    const permission = toolPermissions[tool.function.name];
    return permission ? can(principal, permission) : false;
  });
}

export interface ToolDependencies {
  tasks: TaskService;
  memory: MemoryStore;
  audit: AuditStore;
}

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

function auditMemory(
  dependencies: ToolDependencies,
  context: OperationContext,
  action: string,
  result: "allowed" | "denied",
  content?: string,
): void {
  dependencies.audit.record({
    requestId: context.requestId,
    actorId: context.principal.id,
    action,
    result,
    resource: { type: "memory" },
    changes: content ? { content } : undefined,
  });
}

export function executeTool(
  name: string,
  rawArgs: string,
  context: OperationContext,
  dependencies: ToolDependencies,
): ToolResult {
  try {
    if (name === "list_tasks") {
      const args = listTasksArgs.parse(JSON.parse(rawArgs));
      const tasks = dependencies.tasks.list(context);
      const filtered = args.includeDone ? tasks : tasks.filter((task) => !task.done);
      return { ok: true, data: filtered };
    }

    if (name === "create_task") {
      const args = createTaskArgs.parse(JSON.parse(rawArgs));
      return { ok: true, data: dependencies.tasks.create(context, args.title) };
    }

    if (name === "update_task") {
      const args = updateTaskArgs.parse(JSON.parse(rawArgs));
      const task = dependencies.tasks.update(context, args.id, {
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.done === undefined ? {} : { done: args.done }),
      });
      return task ? { ok: true, data: task } : { ok: false, error: "找不到这条任务。" };
    }

    if (name === "delete_task") {
      const args = deleteTaskArgs.parse(JSON.parse(rawArgs));
      return dependencies.tasks.remove(context, args.id)
        ? { ok: true, data: { id: args.id, deleted: true } }
        : { ok: false, error: "找不到这条任务。" };
    }

    if (name === "remember_memory") {
      const args = rememberMemoryArgs.parse(JSON.parse(rawArgs));
      if (!can(context.principal, "memory:write")) {
        auditMemory(dependencies, context, "memory.write", "denied", args.content);
        throw new PermissionDeniedError("memory:write");
      }
      const memory = dependencies.memory.remember(context.principal.id, args.kind, args.content);
      auditMemory(dependencies, context, "memory.write", "allowed", args.content);
      return { ok: true, data: memory };
    }

    return { ok: false, error: "未知工具。" };
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : "工具执行失败。",
    };
  }
}
