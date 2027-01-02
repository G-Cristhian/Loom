import type { IpcMain, WebContents } from "electron";
import { StorageError, type StorageResult } from "./storage-result.js";

export type RegisteredAction = {
  argumentCount: number | readonly number[];
  action: (...args: unknown[]) => Promise<unknown>;
  browserAction?: (...args: unknown[]) => Promise<unknown>;
};
const registries = new WeakMap<object, Map<string, RegisteredAction>>();

export function storageRegistry(ipcMain: object): ReadonlyMap<string, RegisteredAction> {
  let registry = registries.get(ipcMain);
  if (!registry) {
    registry = new Map();
    registries.set(ipcMain, registry);
  }
  return registry;
}

export async function invokeStorageAction(
  entry: RegisteredAction,
  args: unknown[],
): Promise<StorageResult<unknown>> {
  const counts =
    typeof entry.argumentCount === "number" ? [entry.argumentCount] : entry.argumentCount;
  if (!counts.includes(args.length)) return { ok: false, code: "invalid" };
  try {
    return { ok: true, value: await entry.action(...args) };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof StorageError ? error.code : "storage",
      ...(error instanceof StorageError && error.field ? { field: error.field } : {}),
      ...(error instanceof StorageError && error.userMessage ? { message: error.userMessage } : {}),
    };
  }
}

export function storageHandler(ipcMain: Pick<IpcMain, "handle">, contents: WebContents) {
  return (
    channel: string,
    argumentCount: number | readonly number[],
    action: (...args: unknown[]) => Promise<unknown>,
    browserAction?: (...args: unknown[]) => Promise<unknown>,
  ) => {
    const entry = { argumentCount, action, browserAction };
    (storageRegistry(ipcMain) as Map<string, RegisteredAction>).set(channel, entry);
    ipcMain.handle(channel, async (event, ...args): Promise<StorageResult<unknown>> => {
      try {
        if (
          contents.isDestroyed() ||
          event.sender !== contents ||
          event.senderFrame !== contents.mainFrame
        ) {
          return { ok: false, code: "invalid" };
        }
        return await invokeStorageAction(entry, args);
      } catch {
        return { ok: false, code: "storage" };
      }
    });
  };
}
