import fs from "node:fs/promises";
import type { AgentFileStore } from "./agent-files.js";
import type { FilePicker } from "./file-picker.js";
import { listKnowledgeBaseFiles, validKnowledgeBaseFolder } from "./knowledge-base-files.js";
import type { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";
import { validSlugId } from "./text-validation.js";

export function registerKnowledgeBaseActions(handle: ReturnType<typeof storageHandler>,
  store: Pick<AgentFileStore, "get" | "setKnowledgeBase">, picker: FilePicker): void {
  async function agent(id: unknown) {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const saved = await store.get(id);
    if (!saved) throw new StorageError("invalid");
    return saved;
  }
  handle("agents:chooseKnowledgeBase", 1, async (id) => {
    const saved = await agent(id);
    const result = await picker.dialog.showOpenDialog(picker.window, {
      title: S.knowledgeBase.dialogTitle, properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths.length) return saved;
    const folder = result.filePaths[0];
    if (!validKnowledgeBaseFolder(folder)) throw new StorageError("invalid");
    return store.setKnowledgeBase(id, await fs.realpath(folder));
  });
  handle("agents:removeKnowledgeBase", 1, async (id) => {
    return store.setKnowledgeBase(id, null);
  });
  handle("agents:knowledgeBaseFiles", 1, async (id) => {
    const saved = await agent(id);
    return saved.knowledgeBase ? listKnowledgeBaseFiles(saved.knowledgeBase.folder) : { status: "missing" };
  });
}
