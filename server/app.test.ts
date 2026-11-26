import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import type { AuditRecord } from "./audit.ts";
import { createAgentReply, type Reply } from "./agent.ts";
import { createApp } from "./app.ts";
import { createJsonlAuditStore } from "./audit.ts";
import { createAuthenticator, type Authenticator, type Principal } from "./auth.ts";
import { createJsonMemoryStore } from "./memory.ts";
import { createJsonTaskStore } from "./task-store.ts";
import { createTaskService } from "./task-service.ts";
import { createJsonlTraceStore } from "./trace.ts";

interface TestAppOptions {
  reply?: Reply;
  authenticator?: Authenticator;
  token?: string;
}

async function startTestApp(t: TestContext, options: TestAppOptions = {}) {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "tasks.json");
  const auditFilename = join(directory, "audit.jsonl");
  const audit = createJsonlAuditStore(auditFilename);
  const taskStore = createJsonTaskStore(filename);
  const tasks = createTaskService(taskStore, audit);
  const conversations: ChatMessage[][] = [];
  const principals: Principal[] = [];
  const reply: Reply =
    options.reply ??
    (async (messages, context) => {
      conversations.push(messages);
      principals.push(context.principal);
      return "收到";
    });
  const authenticator = options.authenticator ?? createAuthenticator();
  const app = createApp({ reply, tasks, authenticator, audit });

  const server = app.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  async function request(method: string, path: string, body?: unknown, token = options.token) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const responseBody =
      response.status === 204
        ? null
        : await response.json().catch(() => ({ error: "非 JSON 响应" }));
    return {
      status: response.status,
      body: responseBody,
      requestId: response.headers.get("x-request-id"),
    };
  }

  return { request, conversations, principals, filename, auditFilename, taskStore, tasks };
}

async function readJsonLines<T>(filename: string): Promise<T[]> {
  const content = await readFile(filename, "utf8").catch(() => "");
  return content
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

test("任务 API 可以创建、列出、修改和删除任务", async (t) => {
  const { request } = await startTestApp(t);
  const collection = "/api/tasks";
  assert.deepEqual((await request("GET", collection)).body, []);

  const created = await request("POST", collection, { title: " 买牛奶 " });
  assert.equal(created.status, 201);
  const task = created.body;
  assert.equal(typeof task.id, "string");
  assert.deepEqual(task, { id: task.id, title: "买牛奶", done: false });

  const item = collection + "/" + task.id;
  const completed = await request("PATCH", item, { done: true });
  assert.deepEqual(completed.body, { ...task, done: true });
  const renamed = await request("PATCH", item, { title: "买面包" });
  assert.deepEqual(renamed.body, { ...task, title: "买面包", done: true });
  assert.deepEqual((await request("GET", collection)).body, [renamed.body]);

  const deleted = await request("DELETE", item);
  assert.equal(deleted.status, 204);
  assert.equal(deleted.body, null);
  assert.equal(typeof deleted.requestId, "string");
  assert.deepEqual((await request("GET", collection)).body, []);
});

test("任务 API 拒绝无效输入并区分不存在的任务", async (t) => {
  const { request } = await startTestApp(t);
  assert.equal((await request("POST", "/api/tasks", { title: " " })).status, 400);
  assert.equal((await request("PATCH", "/api/tasks/missing", {})).status, 400);
  assert.equal((await request("PATCH", "/api/tasks/missing", { done: true })).status, 404);
  assert.equal((await request("DELETE", "/api/tasks/missing")).status, 404);
});

test("更新已有 JSON 清单时保留其他任务和扩展字段", async (t) => {
  const { request, filename } = await startTestApp(t);
  const first = { id: "a", title: "买牛奶", done: false, priority: 1 };
  const second = { id: "b", title: "取快递", done: false };
  await writeFile(filename, JSON.stringify([first, second]));

  assert.equal((await request("PATCH", "/api/tasks/a", { done: true })).status, 200);
  assert.deepEqual(createJsonTaskStore(filename).list(), [{ ...first, done: true }, second]);
});

test("聊天 API 只将有效的完整对话和 Principal 传给智能体", async (t) => {
  const { request, conversations, principals } = await startTestApp(t);
  const messages = [
    { role: "user", content: "你好" },
    { role: "assistant", content: "你好！" },
    { role: "user", content: "今天有哪些待办？" },
  ];
  const valid = await request("POST", "/api/chat", { messages });
  assert.deepEqual(valid.body, { reply: "收到" });
  assert.deepEqual(conversations, [messages]);
  assert.deepEqual(principals, [{ id: "local-owner", role: "owner" }]);

  const invalid = await request("POST", "/api/chat", { messages: messages.slice(0, 2) });
  assert.equal(invalid.status, 400);
  assert.equal(conversations.length, 1);
});

test("README 验收对话可以通过 Agent 工具完成", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-acceptance-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const taskFilename = join(directory, "tasks.json");
  const auditFilename = join(directory, "audit.jsonl");
  const traceFilename = join(directory, "traces.jsonl");
  const memoryFilename = join(directory, "memory.json");
  const audit = createJsonlAuditStore(auditFilename);
  const taskStore = createJsonTaskStore(taskFilename);
  const taskService = createTaskService(taskStore, audit);
  const memory = createJsonMemoryStore(memoryFilename);
  const trace = createJsonlTraceStore(traceFilename);
  const reply = createAgentReply({
    tasks: taskService,
    memory,
    audit,
    trace,
    modelName: "local-parser",
  });
  const { request } = await startTestApp(t, { reply });

  const conversation: ChatMessage[] = [];
  async function say(content: string) {
    conversation.push({ role: "user", content });
    const result = await request("POST", "/api/chat", { messages: conversation });
    assert.equal(result.status, 200);
    conversation.push({ role: "assistant", content: result.body.reply });
    return result.body.reply as string;
  }

  assert.match(await say("帮我记一下买牛奶"), /买牛奶/);
  assert.match(await say("再记一条取快递"), /取快递/);
  const listed = await say("我有哪些任务？");
  assert.match(listed, /买牛奶/);
  assert.match(listed, /取快递/);
  assert.match(listed, /\[待办\]/);

  assert.match(await say("牛奶买好了"), /已完成|完成/);
  let tasks = createJsonTaskStore(taskFilename).list();
  assert.equal(tasks.find((task) => task.title === "买牛奶")?.done, true);
  assert.equal(tasks.find((task) => task.title === "取快递")?.done, false);

  assert.match(await say("取快递这条删掉吧"), /删除/);
  tasks = createJsonTaskStore(taskFilename).list();
  assert.deepEqual(tasks.map((task) => task.title), ["买牛奶"]);

  const finalList = await say("再给我看看清单");
  assert.match(finalList, /买牛奶/);
  assert.doesNotMatch(finalList, /取快递/);
  assert.match(finalList, /\[已完成\]/);

  const traces = await readJsonLines<Record<string, unknown>>(traceFilename);
  const audits = await readJsonLines<AuditRecord>(auditFilename);
  assert.equal(traces.length, 6);
  assert.ok(
    traces.some((trace) => Array.isArray(trace.toolCalls) && trace.toolCalls.length > 0),
  );
  assert.ok(audits.some((event) => event.action === "task.create"));
  assert.ok(audits.some((event) => event.action === "task.update"));
  assert.ok(audits.some((event) => event.action === "task.delete"));
  for (let index = 1; index < audits.length; index += 1) {
    assert.equal(audits[index]!.previousHash, audits[index - 1]!.hash);
  }
});

test("设置 OWNER_TOKEN 后拒绝匿名请求并允许 Bearer Token", async (t) => {
  const { request, auditFilename } = await startTestApp(t, {
    authenticator: createAuthenticator("top-secret"),
  });

  const anonymous = await request("GET", "/api/tasks");
  assert.equal(anonymous.status, 401);
  assert.equal((await request("GET", "/api/tasks", undefined, "wrong")).status, 401);
  assert.equal((await request("GET", "/api/tasks", undefined, "top-secret")).status, 200);
  const session = await request("GET", "/api/session", undefined, "top-secret");
  assert.deepEqual(session.body, { principal: { id: "owner", role: "owner" }, localMode: false });

  const audits = await readJsonLines<AuditRecord>(auditFilename);
  assert.ok(audits.some((event) => event.action === "auth.login" && event.result === "denied"));
});

test("viewer 只能查看任务，不能创建或删除", async (t) => {
  const viewerAuthenticator: Authenticator = {
    localMode: false,
    authenticate(header) {
      return header === "Bearer viewer-token" ? { id: "viewer", role: "viewer" } : undefined;
    },
  };
  const { request } = await startTestApp(t, { authenticator: viewerAuthenticator, token: "viewer-token" });
  assert.equal((await request("GET", "/api/tasks")).status, 200);
  assert.equal((await request("POST", "/api/tasks", { title: "不能创建" })).status, 403);
});

test("长期 Memory 可以跨 Agent 实例持久化", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-memory-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const audit = createJsonlAuditStore(join(directory, "audit.jsonl"));
  const tasks = createTaskService(createJsonTaskStore(join(directory, "tasks.json")), audit);
  const memory = createJsonMemoryStore(join(directory, "memory.json"));
  const trace = createJsonlTraceStore(join(directory, "traces.jsonl"));
  const reply = createAgentReply({ tasks, memory, audit, trace, modelName: "local-parser" });
  const context = { principal: { id: "local-owner", role: "owner" as const }, requestId: "memory-request" };

  assert.match(
    await reply([{ role: "user", content: "记住我喜欢简短回答" }], context),
    /已记住/,
  );

  const reloadedReply = createAgentReply({
    tasks,
    memory: createJsonMemoryStore(join(directory, "memory.json")),
    audit,
    trace,
    modelName: "local-parser",
  });
  assert.match(
    await reloadedReply([{ role: "user", content: "我的偏好是什么？" }], {
      ...context,
      requestId: "memory-request-2",
    }),
    /简短回答/,
  );
});
