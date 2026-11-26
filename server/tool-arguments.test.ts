import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentReply } from "./agent.ts";
import { createJsonlAuditStore } from "./audit.ts";
import { createJsonMemoryStore } from "./memory.ts";
import { createJsonTaskStore } from "./task-store.ts";
import { createTaskService } from "./task-service.ts";
import { createJsonlTraceStore } from "./trace.ts";

test("模型返回的 JSON 字符串不会被重复编码", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-tool-arguments-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const taskFilename = join(directory, "tasks.json");
  const traceFilename = join(directory, "traces.jsonl");
  const audit = createJsonlAuditStore(join(directory, "audit.jsonl"));
  const taskService = createTaskService(createJsonTaskStore(taskFilename), audit);
  const memory = createJsonMemoryStore(join(directory, "memory.json"));
  const trace = createJsonlTraceStore(traceFilename);
  let modelCalls = 0;

  const model = {
    chat: {
      completions: {
        create: async () => {
          modelCalls += 1;
          if (modelCalls === 1) {
            return {
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call-valid-json",
                        type: "function",
                        function: {
                          name: "create_task",
                          arguments: JSON.stringify({ title: "买牛奶" }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          }
          return {
            choices: [{ message: { role: "assistant", content: "已添加待办“买牛奶”。" } }],
          };
        },
      },
    },
  } as unknown as NonNullable<Parameters<typeof createAgentReply>[0]["model"]>;

  const reply = createAgentReply({
    tasks: taskService,
    memory,
    audit,
    trace,
    model,
    modelName: "fake-model",
  });

  const answer = await reply([{ role: "user", content: "帮我记一下买牛奶" }], {
    principal: { id: "local-owner", role: "owner" },
    requestId: "valid-tool-args",
  });

  assert.equal(answer, "已添加待办“买牛奶”。");
  assert.equal(modelCalls, 2);
  assert.deepEqual(
    createJsonTaskStore(taskFilename).list().map((task) => task.title),
    ["买牛奶"],
  );

  const traceRecord = JSON.parse((await readFile(traceFilename, "utf8")).trim()) as {
    toolCalls: Array<{ name: string; ok: boolean }>;
  };
  assert.deepEqual(traceRecord.toolCalls.map(({ name, ok }) => ({ name, ok })), [
    { name: "create_task", ok: true },
  ]);
});
