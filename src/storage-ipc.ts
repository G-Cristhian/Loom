import type { IpcMain, WebContents } from "electron";
import { StorageError, type StorageResult } from "./storage-result.js";

export function storageHandler(ipcMain: Pick<IpcMain, "handle">, contents: WebContents) {
  return (channel: string, argumentCount: number | readonly number[], action: (...args: unknown[]) => Promise<unknown>) => {
    const counts = typeof argumentCount === "number" ? [argumentCount] : argumentCount;
    ipcMain.handle(channel, async (event, ...args): Promise<StorageResult<unknown>> => {
      try {
        if (contents.isDestroyed() || event.sender !== contents || event.senderFrame !== contents.mainFrame
          || !counts.includes(args.length)) {
          return { ok: false, code: "invalid" };
        }
        return { ok: true, value: await action(...args) };
      } catch (error) {
        return { ok: false, code: error instanceof StorageError ? error.code : "storage",
          ...(error instanceof StorageError && error.field ? { field: error.field } : {}),
          ...(error instanceof StorageError && error.userMessage ? { message: error.userMessage } : {}) };
      }
    });
  };
}
