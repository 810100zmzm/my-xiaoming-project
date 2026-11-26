import { Router, type Response } from "express";
import { z } from "zod";
import type { Principal } from "./auth.ts";
import type { OperationContext, TaskService } from "./task-service.ts";

const createTaskSchema = z.strictObject({ title: z.string().trim().min(1).max(200) });
const updateTaskSchema = createTaskSchema
  .partial()
  .extend({ done: z.boolean().optional() })
  .refine((changes) => Object.keys(changes).length > 0);

const taskNotFound = { error: "找不到这条任务。" };

function context(response: Response): OperationContext {
  return {
    principal: response.locals.principal as Principal,
    requestId: response.locals.requestId as string,
  };
}

export function taskRouter(tasks: TaskService) {
  const router = Router();

  router.get("/", (_request, response) => {
    response.json(tasks.list(context(response)));
  });

  router.post("/", (request, response) => {
    const input = createTaskSchema.safeParse(request.body);
    if (!input.success) {
      return response.status(400).json({ error: "请提供 1 至 200 个字符的任务标题。" });
    }
    response.status(201).json(tasks.create(context(response), input.data.title));
  });

  router.patch("/:id", (request, response) => {
    const input = updateTaskSchema.safeParse(request.body);
    if (!input.success) {
      return response.status(400).json({ error: "请提供有效的 title 或 done 字段。" });
    }

    const updated = tasks.update(context(response), request.params.id, input.data);
    if (!updated) return response.status(404).json(taskNotFound);
    response.json(updated);
  });

  router.delete("/:id", (request, response) => {
    if (!tasks.remove(context(response), request.params.id)) {
      return response.status(404).json(taskNotFound);
    }
    response.sendStatus(204);
  });

  return router;
}
