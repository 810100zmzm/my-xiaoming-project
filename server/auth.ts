import { timingSafeEqual } from "node:crypto";

export type Permission =
  | "chat:use"
  | "task:read"
  | "task:create"
  | "task:update"
  | "task:delete"
  | "memory:read"
  | "memory:write"
  | "audit:read";

export type Role = "owner" | "viewer";

export interface Principal {
  id: string;
  role: Role;
}

const rolePermissions: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set([
    "chat:use",
    "task:read",
    "task:create",
    "task:update",
    "task:delete",
    "memory:read",
    "memory:write",
    "audit:read",
  ]),
  viewer: new Set(["chat:use", "task:read"]),
};

const localOwner: Principal = { id: "local-owner", role: "owner" };
const configuredOwner: Principal = { id: "owner", role: "owner" };

export interface Authenticator {
  authenticate(authorization: string | undefined): Principal | undefined;
  localMode: boolean;
}

export function createAuthenticator(ownerToken = process.env.OWNER_TOKEN): Authenticator {
  const token = ownerToken?.trim();
  if (!token) return { authenticate: () => localOwner, localMode: true };

  const expected = Buffer.from(token);

  return {
    localMode: false,
    authenticate(authorization) {
      if (!authorization?.startsWith("Bearer ")) return undefined;
      const supplied = Buffer.from(authorization.slice("Bearer ".length));
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return undefined;
      return configuredOwner;
    },
  };
}

export function can(principal: Principal, permission: Permission): boolean {
  return rolePermissions[principal.role].has(permission);
}

export class PermissionDeniedError extends Error {
  readonly permission: Permission;

  constructor(permission: Permission) {
    super("没有执行该操作的权限。");
    this.name = "PermissionDeniedError";
    this.permission = permission;
  }
}

export function requirePermission(principal: Principal, permission: Permission): void {
  if (!can(principal, permission)) throw new PermissionDeniedError(permission);
}
