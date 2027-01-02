import type { SessionErrorCode } from "./sessions/session.js";

export type StorageErrorCode =
  | "desktopOnly"
  | "storage"
  | "keychain"
  | "invalid"
  | "continuationUnavailable"
  | "imagesUnsupported"
  | SessionErrorCode;

export type StorageErrorField =
  | "trigger.folder"
  | "trigger.pattern"
  | "output.file"
  | "output.webhook.url"
  | "output.webhook.secret"
  | `steps.${number}.${"parallel" | "pauseForReview"}`
  | `steps.${number}.condition`
  | `steps.${number}.condition.${"pattern" | "onMatch" | "onNoMatch"}`;
export class StorageError extends Error {
  constructor(
    public readonly code: StorageErrorCode,
    public readonly field?: StorageErrorField,
    message: string = code,
    public readonly userMessage?: string,
  ) {
    super(message);
    this.name = "StorageError";
  }
}

export type StorageResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: StorageErrorCode; field?: StorageErrorField; message?: string };
