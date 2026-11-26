import { join } from "node:path";
import { createAgentReply } from "./agent.ts";
import { createApp } from "./app.ts";
import { createJsonlAuditStore } from "./audit.ts";
import { createAuthenticator } from "./auth.ts";
import { createJsonMemoryStore } from "./memory.ts";
import { getModelClient, model as modelName } from "./model.ts";
import { createJsonTaskStore } from "./task-store.ts";
import { createTaskService } from "./task-service.ts";
import { createJsonlTraceStore } from "./trace.ts";

const tasks = createJsonTaskStore(join("data", "tasks.json"));
const audit = createJsonlAuditStore(join("data", "audit.jsonl"));
const taskService = createTaskService(tasks, audit);
const memory = createJsonMemoryStore(join("data", "memory.json"));
const trace = createJsonlTraceStore(join("data", "traces.jsonl"));
const authenticator = createAuthenticator();
const model = process.env.DEEPSEEK_API_KEY ? getModelClient() : undefined;

const reply = createAgentReply({
  tasks: taskService,
  memory,
  audit,
  trace,
  model,
  modelName,
});
const app = createApp({ reply, tasks: taskService, authenticator, audit });
const port = Number(process.env.PORT || 3000);

app.listen(port, "127.0.0.1", () => {
  console.log(`小明智能体已启动：http://127.0.0.1:${port}`);
  console.log(model ? `模型：${modelName}` : "模型：未配置 API Key，使用本地中文意图解析");
  console.log(
    authenticator.localMode
      ? "权限：本地单用户模式，建议设置 OWNER_TOKEN 开启 Token 认证"
      : "权限：Bearer Token 已启用",
  );
});
