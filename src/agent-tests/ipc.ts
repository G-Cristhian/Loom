import type { IpcMain, WebContents } from "electron";
import type { AgentFileStore } from "../agent-files.js";
import { storageHandler } from "../storage-ipc.js";
import { StorageError } from "../storage-result.js";
import { validSlugId } from "../text-validation.js";
import type { createAgentTestRunner } from "./runner.js";

export function registerAgentTestsHandlers(ipc: Pick<IpcMain, "handle">, contents: WebContents, store: Pick<AgentFileStore, "readTests" | "saveTests" | "readTestRuns">, runner: ReturnType<typeof createAgentTestRunner>) {
  const handle = storageHandler(ipc, contents);
  handle("agentTests:list", 1, (id) => store.readTests(id));
  handle("agentTests:save", 2, (id, cases) => store.saveTests(id, cases));
  handle("agentTests:history", 1, (id) => store.readTestRuns(id));
  handle("agentTests:run", 2, async (id, cases) => {
    if (!validSlugId(id) || (cases !== null && (!Array.isArray(cases) || !cases.every((value) => typeof value === "string")))) throw new StorageError("invalid");
    return runner.start(id, cases === null ? undefined : cases as string[]);
  });
  handle("agentTests:status", 1, async (id) => { if (!validSlugId(id)) throw new StorageError("invalid"); return runner.status(id); });
  handle("agentTests:cancel", 1, async (id) => { if (!validSlugId(id)) throw new StorageError("invalid"); runner.cancel(id); });
}
