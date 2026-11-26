import type OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { ChatMessage } from "../shared/chat.ts";
import type { Principal } from "./auth.ts";
import type { MemorySnapshot } from "./memory.ts";
import type { Task } from "./task-store.ts";
import type { OperationContext } from "./task-service.ts";
import type { TraceStore } from "./trace.ts";
import { executeTool, toolsForPrincipal, type ToolDependencies, type ToolResult } from "./tools.ts";

export interface ReplyContext extends OperationContext {
  principal: Principal;
}

export type Reply = (messages: ChatMessage[], context: ReplyContext) => Promise<string>;

interface AgentOptions extends ToolDependencies {
  model?: OpenAI;
  modelName: string;
  trace: TraceStore;
}

const MAX_HISTORY_MESSAGES = 20;
const MAX_TOOL_ROUNDS = 4;

function formatMemory(memory: MemorySnapshot): string {
  const lines = [
    ...memory.facts.map((fact) => `- 事实：${fact}`),
    ...memory.preferences.map((preference) => `- 偏好：${preference}`),
  ];
  return lines.length > 0 ? lines.join("\n") : "- 暂无长期记忆";
}

function systemPrompt(memory: MemorySnapshot): string {
  return [
    "你是小明智能体，负责通过中文对话管理用户的本地待办清单。",
    "创建、查看、完成、修改和删除任务时必须调用提供的工具，不能虚构任务或执行结果。",
    "修改或删除前先用 list_tasks 找到真实任务 ID。",
    "如果标题匹配到多条任务，先向用户确认，不要自行猜测。",
    "删除必须有明确目标；不确定时先追问。",
    "工具返回失败时，如实说明原因。",
    "长期记忆只用于稳定事实和偏好，不要保存临时任务。",
    "当前长期记忆：",
    formatMemory(memory),
  ].join("\n");
}

function trimPunctuation(value: string): string {
  return value.replace(/^[\s，。！？,.!;；:：]+/, "").replace(/[\s，。！？,.!;；:：]+$/, "");
}

function stripPrefixes(value: string, prefixes: string[]): string {
  let result = value.trim();
  for (const prefix of prefixes) {
    if (result.startsWith(prefix)) {
      result = trimPunctuation(result.slice(prefix.length));
      break;
    }
  }
  return result;
}

function findMatchingTasks(tasks: Task[], query: string): Task[] {
  const normalized = query
    .replace(/^把/, "")
    .replace(/(?:这条|这个|那条|那个)/g, "")
    .replace(/(?:吧|呀|啊|了)$/g, "")
    .trim();
  if (!normalized) return [];
  return tasks.filter((task) => task.title.includes(normalized) || normalized.includes(task.title));
}

function formatTasks(tasks: Task[]): string {
  if (tasks.length === 0) return "当前没有待办任务。";
  return tasks
    .map((task, index) => `${index + 1}. ${task.done ? "[已完成]" : "[待办]"} ${task.title}`)
    .join("\n");
}

function completionQuery(text: string): string | undefined {
  const patterns = [
    /^把?(.+?)(?:标记为|设为|改成)?(?:已完成|完成)$/,
    /^(?:我)?(?:完成了|做完|搞定|办完)(.+)$/,
    /^把?(.+?)(?:已经)?(?:买好了|做好了|完成了|办好了|搞定了|弄好了)$/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return trimPunctuation(match[1]);
  }
  return undefined;
}

function deletionQuery(text: string): string | undefined {
  const patterns = [
    /^把?(.+?)(?:这条|这个|那条|那个)?(?:删掉|删除|移除)(?:吧|呀|啊)?$/,
    /^(.+?)(?:这条|这个|那条|那个)(?:删掉|删除|移除|不要了)(?:吧|呀|啊)?$/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return trimPunctuation(match[1]);
  }
  return undefined;
}

function createQuery(text: string): string | undefined {
  const prefixes = [
    "帮我记一下",
    "帮我记一条",
    "帮我记",
    "再记一条",
    "再记一下",
    "记一下",
    "记一条",
    "提醒我",
    "添加任务",
    "新增任务",
    "添加",
    "新增",
    "创建",
  ];
  const query = stripPrefixes(text, prefixes);
  return query && query !== text ? query : undefined;
}

export function createAgentReply(options: AgentOptions): Reply {
  function invokeTool(
    name: string,
    args: unknown,
    context: ReplyContext,
    trace: ReturnType<TraceStore["start"]>,
  ): ToolResult {
    const started = performance.now();
    const rawArgs = typeof args === "string" ? args : JSON.stringify(args ?? null);
    const result = executeTool(name, rawArgs, context, options);
    trace.tool(name, result.ok, Math.round(performance.now() - started), result.error);
    return result;
  }

  async function runModel(
    messages: ChatMessage[],
    context: ReplyContext,
    memory: MemorySnapshot,
    trace: ReturnType<TraceStore["start"]>,
  ): Promise<string> {
    const model = options.model;
    if (!model) throw new Error("模型客户端未初始化。");

    const availableTools = toolsForPrincipal(context.principal);
    const chatMessages: ChatCompletionMessageParam[] = [
      { role: "system", content: systemPrompt(memory) },
      ...messages.slice(-MAX_HISTORY_MESSAGES).map(
        (message): ChatCompletionMessageParam => ({ role: message.role, content: message.content }),
      ),
    ];

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const modelStarted = performance.now();
      let completion;
      try {
        completion = await model.chat.completions.create({
          model: options.modelName,
          messages: chatMessages,
          temperature: 0.2,
          ...(availableTools.length > 0
            ? { tools: availableTools, tool_choice: "auto" as const }
            : {}),
        });
      } catch (cause) {
        trace.model(false, Math.round(performance.now() - modelStarted));
        throw cause;
      }
      trace.model(true, Math.round(performance.now() - modelStarted));
      const assistant = completion.choices[0]?.message;
      if (!assistant) throw new Error("模型没有返回内容。");

      const toolCalls = (assistant.tool_calls ?? []).filter((call) => call.type === "function");
      if (toolCalls.length === 0) {
        return assistant.content?.trim() || "操作已完成。";
      }

      chatMessages.push({
        role: "assistant",
        content: assistant.content ?? null,
        tool_calls: toolCalls.map((call) => ({
          id: call.id,
          type: "function" as const,
          function: {
            name: call.function.name,
            arguments: call.function.arguments,
          },
        })),
      });

      for (const call of toolCalls) {
        const result = invokeTool(call.function.name, call.function.arguments, context, trace);
        chatMessages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
      }
    }

    return "这次请求需要的步骤过多，请拆成几条更明确的消息再试。";
  }

  function runLocal(
    messages: ChatMessage[],
    context: ReplyContext,
    memory: MemorySnapshot,
    trace: ReturnType<TraceStore["start"]>,
  ): string {
    const latest = [...messages].reverse().find((message) => message.role === "user")?.content.trim();
    if (!latest) return "你好，欢迎使用小明智能体";

    if (/我的(?:偏好|记忆)|记住了什么/.test(latest)) {
      return formatMemory(memory);
    }

    if (latest.startsWith("记住")) {
      const content = trimPunctuation(latest.slice("记住".length));
      if (!content) return "请告诉我要记住什么。";
      const kind = /喜欢|偏好|以后|默认|不要/.test(latest) ? "preference" : "fact";
      const result = invokeTool("remember_memory", { kind, content }, context, trace);
      return result.ok ? `已记住：${content}` : result.error ?? "记忆保存失败。";
    }

    if (/有哪些任务|查看.*任务|看看.*(?:待办|清单)|待办列表|给我看看清单|列一下/.test(latest)) {
      const result = invokeTool("list_tasks", { includeDone: true }, context, trace);
      return result.ok ? formatTasks(result.data as Task[]) : result.error ?? "读取任务失败。";
    }

    const typedCompletion = completionQuery(latest);
    if (typedCompletion) {
      const listed = invokeTool("list_tasks", { includeDone: true }, context, trace);
      if (!listed.ok) return listed.error ?? "读取任务失败。";
      const matches = findMatchingTasks(listed.data as Task[], typedCompletion);
      if (matches.length === 0) return `没有找到与“${typedCompletion}”匹配的任务。`;
      if (matches.length > 1) return `找到多条匹配任务：\n${formatTasks(matches)}\n请说得更具体一些。`;
      const updated = invokeTool(
        "update_task",
        { id: matches[0]!.id, done: true },
        context,
        trace,
      );
      return updated.ok ? `已将“${matches[0]!.title}”标记为完成。` : updated.error ?? "更新任务失败。";
    }

    const typedDeletion = deletionQuery(latest);
    if (typedDeletion) {
      const listed = invokeTool("list_tasks", { includeDone: true }, context, trace);
      if (!listed.ok) return listed.error ?? "读取任务失败。";
      const matches = findMatchingTasks(listed.data as Task[], typedDeletion);
      if (matches.length === 0) return `没有找到与“${typedDeletion}”匹配的任务。`;
      if (matches.length > 1) return `找到多条匹配任务：\n${formatTasks(matches)}\n请说得更具体一些。`;
      const deleted = invokeTool("delete_task", { id: matches[0]!.id }, context, trace);
      return deleted.ok ? `已删除“${matches[0]!.title}”。` : deleted.error ?? "删除任务失败。";
    }

    const typedCreation = createQuery(latest);
    if (typedCreation) {
      const created = invokeTool("create_task", { title: typedCreation }, context, trace);
      return created.ok
        ? `已添加待办“${(created.data as Task).title}”。`
        : created.error ?? "创建任务失败。";
    }

    return "你好，欢迎使用小明智能体";
  }

  return async (messages, context) => {
    const memory = options.memory.get(context.principal.id);
    const memoryUsed = [
      ...memory.facts.map((item) => `fact:${item}`),
      ...memory.preferences.map((item) => `preference:${item}`),
    ];
    const trace = options.trace.start({
      requestId: context.requestId,
      actorId: context.principal.id,
      model: options.model ? options.modelName : "local-parser",
      inputMessageCount: messages.length,
      memoryUsed,
    });

    try {
      const answer = options.model
        ? await runModel(messages, context, memory, trace)
        : runLocal(messages, context, memory, trace);
      trace.finish("ok", answer);
      return answer;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "智能体处理失败。";
      trace.finish("failed", "", message);
      throw cause;
    }
  };
}
