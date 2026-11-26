# todo-agent 系统架构文档（已实现版）

> 更新时间：2026-11-26  
> 当前范围：对话式待办管理、Tools、Trace、短期/长期 Memory、权限边界、安全审计  
> 明确不做：RAG、向量数据库、文档切片、embedding 检索

## 1. 系统定位

todo-agent 是一个单机、单进程、前后端同源的待办智能体。浏览器提供聊天界面，Express 负责认证和 API，Agent 通过 DeepSeek Tool Calling 管理任务；没有 API Key 时使用本地中文意图解析。任务、长期记忆、Trace 和审计均持久化到本地文件。

## 2. 总体架构

```mermaid
flowchart LR
    U[浏览器] --> UI[React Chat UI]
    UI -->|POST /api/chat| APP[Express App]
    APP --> AUTH[认证中间件]
    AUTH -->|401| AUDIT[(audit.jsonl)]
    AUTH -->|Principal| CHAT[Chat Route]
    CHAT --> AGENT[Agent]
    AGENT --> MEMORY[(memory.json)]
    AGENT --> TRACE[(traces.jsonl)]
    AGENT --> MODEL[DeepSeek 或本地意图解析]
    MODEL -->|tool_calls| LOOP[Tool Loop]
    LOOP --> GUARD[工具白名单 + Zod + 权限]
    GUARD -->|允许| SERVICE[TaskService]
    SERVICE --> TASKS[(tasks.json)]
    SERVICE --> AUDIT
    GUARD -->|拒绝| AUDIT
    SERVICE --> LOOP
    LOOP --> MODEL
    MODEL --> AGENT
    AGENT --> CHAT
    APP --> TASK_API[Task Routes]
    TASK_API --> SERVICE
    APP --> AUDIT_API[GET /api/audit]
    AUDIT_API --> AUDIT
```

核心原则：模型没有权限，权限属于当前请求的 Principal；模型只能请求调用白名单工具，副作用必须由服务端执行并写入安全审计。

## 3. 模块职责

| 模块 | 职责 |
| --- | --- |
| `server/app.ts` | 请求 ID、认证全部 `/api` 请求、聊天/任务/审计路由 |
| `server/auth.ts` | Principal、owner/viewer 权限、`OWNER_TOKEN` Bearer 认证 |
| `server/task-service.ts` | 所有任务读写的统一授权和审计入口 |
| `server/task-store.ts` | `tasks.json` 原子写入 |
| `server/tools.ts` | 工具 Schema、权限过滤、Zod 参数校验和执行 |
| `server/agent.ts` | 模型调用、工具循环、本地意图解析、Memory 注入 |
| `server/memory.ts` | 按 actor 保存长期事实和偏好 |
| `server/trace.ts` | 请求级 JSONL Trace |
| `server/audit.ts` | 追加式哈希链审计 |
| `src/chat-client.ts` | Bearer Token 和 401 交互 |

## 4. Tools

| 工具 | 参数 | 权限 |
| --- | --- | --- |
| `list_tasks` | `{ includeDone?: boolean }` | `task:read` |
| `create_task` | `{ title: string }` | `task:create` |
| `update_task` | `{ id, title?, done? }` | `task:update` |
| `delete_task` | `{ id: string }` | `task:delete` |
| `remember_memory` | `{ kind, content }` | `memory:write` |

模型只收到当前 Principal 有权限使用的工具。工具参数经过 JSON Schema 提示和 Zod 二次校验；模型返回错误 JSON 时得到结构化工具错误，不会直接造成 500。Agent 最多执行 4 轮工具循环，服务消息最多取最近 20 条。

## 5. Trace

`data/traces.jsonl` 每个聊天请求追加一条摘要，记录 `requestId`、actor、模型、输入消息数、模型耗时、工具调用、Memory 使用情况、状态和回复预览。Trace 用于调试和性能分析，不记录 API Key 或完整提示词，也不承担合规审计职责。

## 6. Memory

- 短期 Memory：复用前端提交的 `messages`，服务端只取最近 20 条。
- 长期 Memory：`data/memory.json`，按 `principal.id` 分成 `facts` 和 `preferences`。
- 每类最多 20 条，每条最多 200 个字符。
- 用户明确说“记住……”或模型调用 `remember_memory` 时写入。
- 任务数据只保存在 TaskStore，不复制进长期 Memory。

Memory 是小型结构化偏好存储，不包含 embedding 或检索，因此不是 RAG。

## 7. RAG 决策

当前不做 RAG。待办是结构化数据，按 ID 和标题直接查询更可靠；当前也没有知识库或文档问答需求。引入切片、embedding、索引更新和召回评估只会增加复杂度，不会改善任务 CRUD 的正确性。

## 8. 权限边界

权限包括 `chat:use`、`task:read/create/update/delete`、`memory:read/write`、`audit:read`。`owner` 拥有全部权限，`viewer` 只有聊天和任务读取权限。

- 未配置 `OWNER_TOKEN`：本地单用户模式，所有请求映射为 `local-owner`。
- 配置 `OWNER_TOKEN`：所有 `/api` 请求必须携带 `Authorization: Bearer <token>`。
- 所有 API 先认证；缺失或错误 Token 返回 401。
- 已认证但越权返回 403。
- Agent 不拥有独立权限，必须继承当前请求 Principal。
- 工具执行前再次检查权限，不能依赖前端隐藏按钮。
- `data/` 不进入静态资源目录。

## 9. 审计

`data/audit.jsonl` 记录认证失败、权限拒绝、任务增删改、Memory 写入和审计读取。每条记录包含 `eventId`、时间、`requestId`、actor、action、resource、result、reason、变更摘要、`previousHash` 和 SHA-256 `hash`。

哈希链可发现单条篡改或插入删除，但本地文件不是外部不可变存储。生产环境仍应接入 WORM 存储、集中日志或签名服务。

## 10. 数据文件

| 文件 | 写入方式 | 内容 |
| --- | --- | --- |
| `data/tasks.json` | 临时文件 + rename | 任务数组 |
| `data/memory.json` | 临时文件 + rename | 长期事实和偏好 |
| `data/traces.jsonl` | append | 请求级 Trace |
| `data/audit.jsonl` | append | 安全审计 |

`data/` 和 `dist/` 已加入 `.gitignore`。

## 11. HTTP 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/session` | 当前 Principal 和运行模式 |
| `POST` | `/api/chat` | 提交完整对话并返回回复 |
| `GET/POST` | `/api/tasks` | 查询/创建任务 |
| `PATCH/DELETE` | `/api/tasks/:id` | 修改/删除任务 |
| `GET` | `/api/audit?limit=100` | 读取最近审计记录，最多 500 条 |

设置 Token 后的请求头：

```http
Authorization: Bearer <OWNER_TOKEN>
```

## 12. 验证

```sh
npm test
npm run typecheck
npm run lint
npm run build
```

当前 `npm test` 覆盖 10 个场景，包括 README 验收对话、401/403、viewer 权限、Memory 持久化和模型损坏工具参数。验证结果：10/10 通过，类型检查和 lint 通过。

## 13. 已知边界

- 单机单进程，默认只监听 `127.0.0.1`。
- 文件存储无跨进程锁，不适合多实例共享。
- 当前只有一个生产 Token，任务尚未增加 `ownerId`。
- 聊天历史只在浏览器内存，刷新后清空。
- 尚未实现限流、CSRF 策略、TLS 终止和密钥轮换。
- 没有指标、告警和集中日志。
- 明确不实现 RAG。

升级为多用户系统时，必须在任务模型和存储层增加 `ownerId` 并强制作用域隔离；只在前端隐藏数据不构成权限边界。
