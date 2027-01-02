import type { IpcMain, WebContents } from "electron";
import type { SessionFileStore } from "./session-files.js";
import type { createSessionRunner } from "./session-runner.js";
import { StorageError } from "./storage-result.js";
import { storageHandler } from "./storage-ipc.js";
import { sessionId } from "./sessions/session.js";
import { normalizeSessionTags } from "./sessions/session-tags.js";

export function registerSessionHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<
    SessionFileStore,
    "list" | "search" | "get" | "clear" | "setTags" | "attachment" | "trace"
  >,
  runner: Pick<
    ReturnType<typeof createSessionRunner>,
    "send" | "busy" | "updateMemory" | "stop" | "test" | "stopTest"
  >,
  broadcast?: (channel: string, payload: unknown) => void,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("sessions:clear", 0, async () => {
    if (runner.busy()) throw new StorageError("busy");
    await store.clear();
  });
  handle("sessions:list", 0, () => store.list());
  handle("sessions:search", 1, (query) => store.search(query));
  handle("sessions:get", 1, (id) => store.get(id));
  handle("sessions:trace", 1, (id) => store.trace(id));
  handle("sessions:attachment", 2, (id, file) => store.attachment(id, file));
  handle("sessions:updateMemory", 1, (id) => runner.updateMemory(id));
  handle("sessions:stop", 1, async (id) => runner.stop(id));
  handle("sessions:send", 2, (id, input) =>
    runner.send(
      id,
      input,
      (event) => {
        if (broadcast) broadcast("sessions:event", event);
        else if (!contents.isDestroyed()) contents.send("sessions:event", event);
      },
      { tools: true },
    ),
  );
  handle("sessions:test", 2, (agent, text) => runner.test(agent, text));
  handle("sessions:stopTest", 0, () => runner.stopTest());
  handle("sessions:setTags", 2, (id, tags) =>
    store.setTags(sessionId(id), normalizeSessionTags(tags)),
  );
}
