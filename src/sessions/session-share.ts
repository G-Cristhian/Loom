export interface SessionShareRequest { sessionId: string; content: string; port: number }
export interface SessionShareStatus { url: string; sessionId: string; title: string; port: number }
export type SessionShareErrorCode = "portInUse" | "startFailed";
export type SessionShareResult = SessionShareStatus | { error: SessionShareErrorCode };

export function validSharePort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535;
}
