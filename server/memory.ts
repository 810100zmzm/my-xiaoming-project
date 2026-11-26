import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type MemoryKind = "fact" | "preference";

export interface MemorySnapshot {
  facts: string[];
  preferences: string[];
}

interface MemoryFile {
  [actorId: string]: MemorySnapshot;
}

export interface MemoryStore {
  get(actorId: string): MemorySnapshot;
  remember(actorId: string, kind: MemoryKind, content: string): MemorySnapshot;
  forget(actorId: string, content: string): boolean;
}

const MAX_ITEMS = 20;
const MAX_LENGTH = 200;

function emptyMemory(): MemorySnapshot {
  return { facts: [], preferences: [] };
}

function normalize(value: MemorySnapshot): MemorySnapshot {
  return {
    facts: value.facts.filter((item) => typeof item === "string").slice(-MAX_ITEMS),
    preferences: value.preferences.filter((item) => typeof item === "string").slice(-MAX_ITEMS),
  };
}

export function createJsonMemoryStore(filename: string): MemoryStore {
  let data: MemoryFile = {};
  if (existsSync(filename)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(filename, "utf8"));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        data = parsed as MemoryFile;
      }
    } catch {
      data = {};
    }
  }

  function save() {
    mkdirSync(dirname(filename), { recursive: true });
    const temporary = filename + ".tmp";
    writeFileSync(temporary, JSON.stringify(data, null, 2) + "\n", "utf8");
    renameSync(temporary, filename);
  }

  return {
    get(actorId) {
      return normalize(data[actorId] ?? emptyMemory());
    },
    remember(actorId, kind, content) {
      const normalized = content.trim().slice(0, MAX_LENGTH);
      const memory = normalize(data[actorId] ?? emptyMemory());
      const key = kind === "fact" ? "facts" : "preferences";
      if (normalized && !memory[key].includes(normalized)) {
        memory[key] = [...memory[key], normalized].slice(-MAX_ITEMS);
        data[actorId] = memory;
        save();
      }
      return memory;
    },
    forget(actorId, content) {
      const normalized = content.trim();
      const memory = normalize(data[actorId] ?? emptyMemory());
      const facts = memory.facts.filter((item) => item !== normalized);
      const preferences = memory.preferences.filter((item) => item !== normalized);
      const changed = facts.length !== memory.facts.length || preferences.length !== memory.preferences.length;
      if (changed) {
        data[actorId] = { facts, preferences };
        save();
      }
      return changed;
    },
  };
}
