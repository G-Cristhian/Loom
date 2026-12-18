export type StorageErrorCode = "storage" | "keychain" | "invalid" | "busy";

export class StorageError extends Error {
  constructor(public readonly code: StorageErrorCode, public readonly field?: "output.file") {
    super(code);
    this.name = "StorageError";
  }
}

export type StorageResult<T> = { ok: true; value: T } | { ok: false; code: StorageErrorCode; field?: "output.file" };
