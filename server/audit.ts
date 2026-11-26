import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export type AuditResult = "allowed" | "denied" | "failed";

export interface AuditResource {
  type: string;
  id?: string;
}

export interface AuditInput {
  requestId: string;
  actorId: string;
  action: string;
  result: AuditResult;
  resource?: AuditResource;
  reason?: string;
  changes?: Record<string, unknown>;
}

export interface AuditRecord extends AuditInput {
  eventId: string;
  timestamp: string;
  previousHash: string | null;
  hash: string;
}

export interface AuditStore {
  record(input: AuditInput): AuditRecord;
  list(limit?: number): AuditRecord[];
}

function hashRecord(record: Omit<AuditRecord, "hash">): string {
  return createHash("sha256").update(JSON.stringify(record)).digest("hex");
}

function readLastHash(filename: string): string | null {
  if (!existsSync(filename)) return null;
  const lines = readFileSync(filename, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  try {
    const last = JSON.parse(lines.at(-1)!) as Partial<AuditRecord>;
    return typeof last.hash === "string" ? last.hash : null;
  } catch {
    return null;
  }
}

export function createJsonlAuditStore(filename: string): AuditStore {
  mkdirSync(dirname(filename), { recursive: true });
  let lastHash = readLastHash(filename);

  return {
    list(limit = 100) {
      if (!existsSync(filename)) return [];
      return readFileSync(filename, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(-limit)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as AuditRecord];
          } catch {
            return [];
          }
        });
    },

    record(input) {
      const withoutHash: Omit<AuditRecord, "hash"> = {
        eventId: randomUUID(),
        timestamp: new Date().toISOString(),
        requestId: input.requestId,
        actorId: input.actorId,
        action: input.action,
        result: input.result,
        resource: input.resource,
        reason: input.reason,
        changes: input.changes,
        previousHash: lastHash,
      };
      const record: AuditRecord = { ...withoutHash, hash: hashRecord(withoutHash) };
      appendFileSync(filename, JSON.stringify(record) + "\n", "utf8");
      lastHash = record.hash;
      return record;
    },
  };
}
