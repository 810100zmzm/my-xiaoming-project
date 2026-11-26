import type { AuditStore } from "./audit.ts";
import { type Permission, type Principal, can, PermissionDeniedError } from "./auth.ts";
import type { Task, TaskChanges, TaskStore } from "./task-store.ts";

export interface OperationContext {
  principal: Principal;
  requestId: string;
}

export interface TaskService {
  list(context: OperationContext): Task[];
  create(context: OperationContext, title: string): Task;
  update(context: OperationContext, id: string, changes: TaskChanges): Task | undefined;
  remove(context: OperationContext, id: string): boolean;
}

function authorize(
  context: OperationContext,
  permission: Permission,
  audit: AuditStore,
): void {
  if (can(context.principal, permission)) return;
  audit.record({
    requestId: context.requestId,
    actorId: context.principal.id,
    action: permission,
    result: "denied",
    reason: "permission_denied",
  });
  throw new PermissionDeniedError(permission);
}

export function createTaskService(tasks: TaskStore, audit: AuditStore): TaskService {
  const service: TaskService = {
    list(context) {
      authorize(context, "task:read", audit);
      return tasks.list();
    },

    create(context, title) {
      authorize(context, "task:create", audit);
      const task = tasks.create(title);
      audit.record({
        requestId: context.requestId,
        actorId: context.principal.id,
        action: "task.create",
        result: "allowed",
        resource: { type: "task", id: task.id },
        changes: { title: task.title, done: task.done },
      });
      return task;
    },

    update(context, id, changes) {
      authorize(context, "task:update", audit);
      const before = tasks.list().find((task) => task.id === id);
      const updated = tasks.update(id, changes);
      if (!updated) {
        audit.record({
          requestId: context.requestId,
          actorId: context.principal.id,
          action: "task.update",
          result: "failed",
          resource: { type: "task", id },
          reason: "not_found",
        });
        return undefined;
      }

      audit.record({
        requestId: context.requestId,
        actorId: context.principal.id,
        action: "task.update",
        result: "allowed",
        resource: { type: "task", id },
        changes: {
          title: { from: before?.title, to: updated.title },
          done: { from: before?.done, to: updated.done },
        },
      });
      return updated;
    },

    remove(context, id) {
      authorize(context, "task:delete", audit);
      const before = tasks.list().find((task) => task.id === id);
      const removed = tasks.remove(id);
      audit.record({
        requestId: context.requestId,
        actorId: context.principal.id,
        action: "task.delete",
        result: removed ? "allowed" : "failed",
        resource: { type: "task", id },
        reason: removed ? undefined : "not_found",
        changes: before ? { title: before.title, done: before.done } : undefined,
      });
      return removed;
    },
  };

  return service;
}
