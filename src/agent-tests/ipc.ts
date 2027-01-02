import type { IpcMain, WebContents } from "electron";
import type { AgentFileStore } from "../agent-files.js";
import { storageHandler } from "../storage-ipc.js";
import { slugId } from "../text-validation.js";
import type { createAgentTestRunner } from "./runner.js";

export function registerAgentTestsHandlers(
  ipc: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<AgentFileStore, "readTests" | "saveTests" | "readTestRuns">,
  runner: ReturnType<typeof createAgentTestRunner>,
) {
  const handle = storageHandler(ipc, contents);
  handle("agentTests:list", 1, (id) => store.readTests(id));
  handle("agentTests:save", 2, (id, cases) => store.saveTests(id, cases));
  handle("agentTests:history", 1, (id) => store.readTestRuns(id));
  handle("agentTests:run", 2, async (id, cases) => {
    return runner.start(slugId(id), cases === null ? undefined : cases);
  });
  handle("agentTests:status", 1, async (id) => {
    return runner.status(slugId(id));
  });
  handle("agentTests:cancel", 1, async (id) => {
    runner.cancel(slugId(id));
  });
}
