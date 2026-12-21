import type { SessionErrorCode } from "./sessions/session.js";

export type StorageErrorCode = "storage" | "keychain" | "invalid" | SessionErrorCode;

export type StorageErrorField = "trigger.folder" | "trigger.pattern" | "output.file" | "output.webhook.url" | "output.webhook.secret";
export class StorageError extends Error {
  constructor(public readonly code: StorageErrorCode, public readonly field?: StorageErrorField) {
    super(code);
    this.name = "StorageError";
  }
}

export type StorageResult<T> = { ok: true; value: T } | { ok: false; code: StorageErrorCode; field?: StorageErrorField };
