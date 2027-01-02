import { StorageError } from "../storage-result.js";
import { MAX_EXPORT_BYTES } from "./session-export.js";

export interface SessionShareRequest {
  sessionId: string;
  content: string;
  port: number;
}
export interface SessionShareStatus {
  url: string;
  sessionId: string;
  title: string;
  port: number;
}
export type SessionShareErrorCode = "portInUse" | "startFailed";
export type SessionShareResult = SessionShareStatus | { error: SessionShareErrorCode };

export function validSharePort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export function validateSharePayload(input: { content: unknown; port: unknown }): {
  content: string;
  port: number;
} {
  const { content, port } = input;
  if (
    !validSharePort(port) ||
    typeof content !== "string" ||
    Buffer.byteLength(content, "utf8") > MAX_EXPORT_BYTES
  )
    throw new StorageError("invalid");
  return { content, port };
}
