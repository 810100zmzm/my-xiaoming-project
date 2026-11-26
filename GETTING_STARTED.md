# 本地开发指南

## 1. 环境与启动

安装 Node.js 24.12 或更高版本（含 npm）。在项目根目录执行：

```powershell
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:3000>。

`npm run dev` 会先构建前端，再用 `node --watch` 启动服务端。服务端代码变化会自动重启；修改 `src/*.tsx` 后，需要重新执行 `npm run build` 并刷新页面。

默认端口是 3000。需要改用其他端口时，在 `.env` 中加入：

```dotenv
PORT=3001
```

## 2. 运行模式

### 2.1 本地单用户模式

不设置 `OWNER_TOKEN` 时，服务端自动进入本地单用户模式：

- 所有 `/api` 请求映射为 `local-owner`。
- 不需要在浏览器输入令牌。
- 适合本机开发和自动化验收。
- 不要把该模式直接暴露到局域网或公网。

### 2.2 Token 认证模式

将示例配置复制为 `.env`：

```powershell
Copy-Item .env.example .env
```

生成一个高熵令牌并写入 `.env`：

```powershell
node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"
```

```dotenv
OWNER_TOKEN=生成的高熵令牌
```

重启服务后，所有 `/api` 请求必须携带：

```http
Authorization: Bearer <OWNER_TOKEN>
```

首次打开页面时可以使用：

```text
http://127.0.0.1:3000/?token=你的令牌
```

前端会把令牌存入 `sessionStorage`，并从地址栏移除明文令牌。直接访问页面时，遇到 401 也会提示输入令牌。

## 3. 模型与本地解析

`.env` 支持以下配置：

```dotenv
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-flash
OWNER_TOKEN=
```

- 配置 `DEEPSEEK_API_KEY`：Agent 使用 DeepSeek Tool Calling。
- 不配置 API Key：使用内置本地中文意图解析，支持创建、查看、完成、删除任务和保存长期记忆。
- 两种模式都会经过同一套权限、任务服务和审计逻辑。

只有实际调用 DeepSeek 时才会产生模型费用。API Key 只保存在本地 `.env` 中，不要提交到仓库。

## 4. 代码入口

| 文件 | 用途 |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 当前系统架构、权限、审计、Tools、Trace 和 Memory 说明 |
| [src/App.tsx](src/App.tsx) | 聊天界面和请求状态 |
| [src/chat-client.ts](src/chat-client.ts) | Bearer Token、聊天请求和 401 提示 |
| [server/index.ts](server/index.ts) | 组装认证、任务、Agent、Trace、Audit 和 Memory |
| [server/app.ts](server/app.ts) | Express 路由和认证中间件 |
| [server/agent.ts](server/agent.ts) | 模型调用、工具循环和本地意图解析 |
| [server/tools.ts](server/tools.ts) | 工具定义、参数校验和权限过滤 |
| [server/task-service.ts](server/task-service.ts) | 任务授权和审计的唯一业务入口 |
| [server/task-store.ts](server/task-store.ts) | 本地 JSON 任务持久化 |
| [server/openapi.yaml](server/openapi.yaml) | HTTP API 契约 |

## 5. 手动验证

以下示例假设未设置 `OWNER_TOKEN`，即本地单用户模式。如果启用了 Token，需要给请求增加：

```powershell
-H "Authorization: Bearer $env:OWNER_TOKEN"
```

### 5.1 查看会话

```powershell
curl.exe -sS http://127.0.0.1:3000/api/session
```

预期返回当前 Principal 和 `localMode`。

### 5.2 聊天

```powershell
curl.exe -sS http://127.0.0.1:3000/api/chat `
  -H "Content-Type: application/json" `
  -d '{"messages":[{"role":"user","content":"帮我记一下买牛奶"}]}'
```

完整对话需要按顺序传入之前的用户消息和助手回复，再追加最新用户消息：

```json
{
  "messages": [
    { "role": "user", "content": "帮我记一下买牛奶" },
    { "role": "assistant", "content": "已添加待办“买牛奶”。" },
    { "role": "user", "content": "我有哪些任务？" }
  ]
}
```

### 5.3 任务 API

```powershell
curl.exe -sS http://127.0.0.1:3000/api/tasks `
  -H "Content-Type: application/json" `
  -d '{"title":"买牛奶"}'

curl.exe -sS http://127.0.0.1:3000/api/tasks
```

### 5.4 审计查询

```powershell
curl.exe -sS "http://127.0.0.1:3000/api/audit?limit=20"
```

## 6. 本地数据

| 文件 | 内容 |
| --- | --- |
| `data/tasks.json` | 任务清单 |
| `data/memory.json` | 长期事实和偏好 |
| `data/traces.jsonl` | 请求级 Agent Trace |
| `data/audit.jsonl` | 安全审计哈希链 |

这些文件在首次写入时自动创建，且已被 `.gitignore` 排除。需要重置本地数据时，先停止服务，再按需删除对应文件。

## 7. 检查命令

```powershell
npm test
npm run typecheck
npm run lint
npm run fmt:check
npm run build
```

测试使用独立临时目录，不会修改项目中的 `data/`。当前测试覆盖 README 验收对话、Token 认证、viewer 权限、长期 Memory 和损坏工具参数等 10 个场景。
