import { createRoot } from "react-dom/client";
import App from "./App.tsx";

const url = new URL(window.location.href);
const token = url.searchParams.get("token")?.trim();
if (token) {
  sessionStorage.setItem("todo-agent-owner-token", token);
  url.searchParams.delete("token");
  window.history.replaceState({}, "", url.toString());
}

createRoot(document.getElementById("root")!).render(<App />);
