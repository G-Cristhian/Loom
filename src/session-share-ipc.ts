import type { IpcMain, WebContents } from "electron";
import type { SessionFileStore } from "./session-files.js";
import { SessionShareError, type SessionShareServer } from "./session-share-server.js";
import { MAX_EXPORT_BYTES } from "./sessions/session-export.js";
import { validSharePort } from "./sessions/session-share.js";
import { sessionId } from "./sessions/session.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { object } from "./text-validation.js";

export function registerSessionShareHandlers(ipcMain: Pick<IpcMain, "handle">, contents: WebContents, options: {
  sessions: Pick<SessionFileStore, "get">; share: SessionShareServer; isClosing?: () => boolean;
}): void {
  const handle = storageHandler(ipcMain, contents);
  let pending = Promise.resolve();
  function enqueue<T>(action: () => Promise<T>): Promise<T> {
    const result = pending.then(action);
    pending = result.then(() => {}, () => {});
    return result;
  }
  handle("share:start", 1, async (input) => {
    const { sessionId: id, content, port } = object(input);
    const validatedId = sessionId(id);
    if (!validSharePort(port) || typeof content !== "string" || Buffer.byteLength(content, "utf8") > MAX_EXPORT_BYTES)
      throw new StorageError("invalid");
    return enqueue(async () => {
      if (options.isClosing?.()) throw new StorageError("invalid");
      const session = await options.sessions.get(validatedId);
      if (contents.isDestroyed() || options.isClosing?.()) throw new StorageError("invalid");
      try { return await options.share.start({ sessionId: session.id, title: session.title, content, port }); }
      catch (error) {
        if (error instanceof SessionShareError) return { error: error.code };
        throw error;
      }
    });
  });
  handle("share:stop", 0, () => enqueue(() => options.share.stop()));
  handle("share:status", 0, async () => options.share.status());
}
