import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

interface ToolTrace {
  name: string;
  ok: boolean;
  durationMs: number;
  error?: string;
}

interface ModelTrace {
  ok: boolean;
  durationMs: number;
}

export interface TraceSession {
  tool(name: string, ok: boolean, durationMs: number, error?: string): void;
  model(ok: boolean, durationMs: number): void;
  finish(status: "ok" | "failed", replyPreview: string, error?: string): void;
}

export interface TraceStore {
  start(input: {
    requestId: string;
    actorId: string;
    model: string;
    inputMessageCount: number;
    memoryUsed: string[];
  }): TraceSession;
}

interface TraceRecord {
  requestId: string;
  actorId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  model: string;
  inputMessageCount: number;
  modelCalls: ModelTrace[];
  toolCalls: ToolTrace[];
  memoryUsed: string[];
  status: "ok" | "failed";
  replyPreview?: string;
  error?: string;
}

export function createJsonlTraceStore(filename: string): TraceStore {
  mkdirSync(dirname(filename), { recursive: true });

  return {
    start(input) {
      const started = performance.now();
      const startedAt = new Date().toISOString();
      const toolCalls: ToolTrace[] = [];
      const modelCalls: ModelTrace[] = [];
      let finished = false;

      return {
        tool(name, ok, durationMs, error) {
          toolCalls.push({ name, ok, durationMs, ...(error ? { error } : {}) });
        },
        model(ok, durationMs) {
          modelCalls.push({ ok, durationMs });
        },
        finish(status, replyPreview, error) {
          if (finished) return;
          finished = true;
          const record: TraceRecord = {
            requestId: input.requestId,
            actorId: input.actorId,
            startedAt,
            finishedAt: new Date().toISOString(),
            durationMs: Math.round(performance.now() - started),
            model: input.model,
            inputMessageCount: input.inputMessageCount,
            modelCalls,
            toolCalls,
            memoryUsed: input.memoryUsed,
            status,
            replyPreview: replyPreview.slice(0, 200),
            ...(error ? { error } : {}),
          };

          try {
            appendFileSync(filename, JSON.stringify(record) + "\n", "utf8");
          } catch (cause) {
            console.error("写入 Trace 失败", cause);
          }
        },
      };
    },
  };
}
