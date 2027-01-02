import type { BrowserWindow, IpcMain, WebContents, dialog } from "electron";
import { buildExport } from "./agents/agent-transfer.js";
import type { AgentExportResult, PickImportResult } from "./agents/transfer-types.js";
import { MAX_TRANSFER_BYTES } from "./agents/transfer-types.js";
import { importAgents, previewImport, type TransferStores } from "./agent-transfer-import.js";
import { agentExportFilename, readAgentImport, writeAgentExport } from "./agent-transfer-files.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { validSlugId } from "./text-validation.js";
import { json } from "./safe-directory.js";
import { S } from "./strings.js";

export function registerAgentTransferHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  options: TransferStores & {
    root: string;
    window: BrowserWindow;
    dialog: Pick<typeof dialog, "showSaveDialog" | "showOpenDialog">;
  },
): void {
  const handle = storageHandler(ipcMain, contents);
  let writes = Promise.resolve();
  handle("agents:export", 1, async (id): Promise<AgentExportResult> => {
    if (id !== null && !validSlugId(id)) throw new StorageError("invalid");
    const all = await options.agents.list();
    const agents = id === null ? all : all.filter((agent) => agent.id === id);
    if (id !== null && !agents.length) throw new StorageError("invalid");
    const now = new Date();
    const tests = new Map(
      await Promise.all(
        agents.map(
          async (agent) => [agent.id, (await options.agents.readTests?.(agent.id)) ?? []] as const,
        ),
      ),
    );
    const { file, skippedWorkflows } = buildExport(
      agents,
      await options.schedules.list(),
      await options.workflows.list(),
      now.toISOString(),
      tests,
    );
    const counts = {
      agents: agents.length,
      schedules: file.agents.reduce((sum, entry) => sum + entry.schedules.length, 0),
      workflows: file.workflows.length,
      skippedWorkflows,
    };
    const text = json(file);
    if (Buffer.byteLength(text, "utf8") > MAX_TRANSFER_BYTES) throw new StorageError("invalid");
    const result = await options.dialog.showSaveDialog(options.window, {
      defaultPath: agentExportFilename(id === null ? null : agents[0].identity.name, now),
      filters: [{ name: S.transfer.fileType, extensions: ["json"] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (result.canceled) return { canceled: true, ...counts };
    if (!result.filePath) throw new StorageError("storage");
    await writeAgentExport(options.root, result.filePath, text);
    return { canceled: false, ...counts };
  });
  handle("agents:pickImport", 0, async (): Promise<PickImportResult> => {
    const result = await options.dialog.showOpenDialog(options.window, {
      filters: [{ name: S.transfer.fileType, extensions: ["loom-agents.json", "json"] }],
      properties: ["openFile"],
    });
    if (result.canceled) return { canceled: true };
    if (result.filePaths.length !== 1) throw new StorageError("invalid");
    const text = await readAgentImport(result.filePaths[0]);
    if (text === undefined)
      return {
        canceled: false,
        text: "",
        preview: { ok: false, errors: [S.transfer.tooLarge], conflicts: {} },
      };
    return {
      canceled: false,
      text,
      preview: await previewImport(text, options.agents, options.root),
    };
  });
  handle("agents:previewImport", 1, async (text) => {
    if (typeof text !== "string") throw new StorageError("invalid");
    return previewImport(text, options.agents, options.root);
  });
  handle("agents:import", 2, async (text, choices) => {
    if (typeof text !== "string") throw new StorageError("invalid");
    const work = writes.then(() => importAgents(text, choices, options));
    writes = work.then(
      () => {},
      () => {},
    );
    return work;
  });
}
