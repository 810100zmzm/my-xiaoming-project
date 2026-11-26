import type { ChatMessage } from "../shared/chat.ts";

const TOKEN_KEY = "todo-agent-owner-token";

function storedToken(): string {
  return sessionStorage.getItem(TOKEN_KEY) ?? "";
}

function saveToken(token: string): void {
  if (token.trim()) sessionStorage.setItem(TOKEN_KEY, token.trim());
}

async function postChat(messages: ChatMessage[], token: string): Promise<Response> {
  return fetch("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ messages }),
  });
}

export async function requestReply(messages: ChatMessage[]): Promise<string> {
  let token = storedToken();
  let response = await postChat(messages, token);

  if (response.status === 401) {
    const entered = window.prompt("请输入 OWNER_TOKEN 访问令牌：", "");
    if (entered?.trim()) {
      token = entered.trim();
      saveToken(token);
      response = await postChat(messages, token);
    }
  }

  const body: unknown = await response.json();
  if (typeof body === "object" && body !== null) {
    if (response.ok && "reply" in body && typeof body.reply === "string") return body.reply;
    if ("error" in body && typeof body.error === "string") throw new Error(body.error);
  }
  throw new Error("服务暂时不可用。");
}
