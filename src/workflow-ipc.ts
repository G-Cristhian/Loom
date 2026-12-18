import type { createWorkflowRunner } from "./workflow-runner.js";
import { slugId } from "./text-validation.js";
import { workflowId } from "./workflows/workflow-validation.js";
import type { IpcMain, WebContents } from "electron";
import type { WorkflowFileStore } from "./workflow-files.js";
import { storageHandler } from "./storage-ipc.js";

export function registerWorkflowHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<WorkflowFileStore, "list" | "create" | "update" | "delete" | "listRuns">,
  runner: Pick<ReturnType<typeof createWorkflowRunner>, "run" | "continue" | "stopRun">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("workflows:run", 1, (id) => runner.run(workflowId(id)));
  handle("workflows:continue", 2, (id, runId) => runner.continue(workflowId(id), slugId(runId)));
  handle("workflows:stop", 2, (id, runId) => runner.stopRun(workflowId(id), slugId(runId)));
  handle("workflows:listRuns", 1, (id) => store.listRuns(workflowId(id)));
  handle("workflows:list", 0, () => store.list());
  handle("workflows:create", 1, (input) => store.create(input));
  handle("workflows:update", 2, (id, input) => store.update(id, input));
  handle("workflows:delete", 1, (id) => store.delete(id));
}
