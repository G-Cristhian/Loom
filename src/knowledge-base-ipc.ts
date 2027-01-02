import { knowledgeFileUnchanged } from "./agents/knowledge-index.js";
import fs from "node:fs/promises";
import type { KnowledgeJobs } from "./knowledge-jobs.js";
import type { AgentFileStore } from "./agent-files.js";
import type { FilePicker } from "./file-picker.js";
import { listKnowledgeBaseFiles, validKnowledgeBaseFolder } from "./knowledge-base-files.js";
import type { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";
import { validSlugId } from "./text-validation.js";

export function registerKnowledgeBaseActions(
  handle: ReturnType<typeof storageHandler>,
  store: Pick<AgentFileStore, "get" | "setKnowledgeBase" | "readKnowledgeIndex">,
  picker: FilePicker,
  jobs?: Pick<KnowledgeJobs, "status" | "check">,
): void {
  async function agent(id: unknown) {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const saved = await store.get(id);
    if (!saved) throw new StorageError("invalid");
    return saved;
  }
  handle("agents:chooseKnowledgeBase", 1, async (id) => {
    const saved = await agent(id);
    const result = await picker.dialog.showOpenDialog(picker.window, {
      title: S.knowledgeBase.dialogTitle,
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths.length) return saved;
    const folder = result.filePaths[0];
    if (!validKnowledgeBaseFolder(folder)) throw new StorageError("invalid");
    const next = await store.setKnowledgeBase(id, await fs.realpath(folder));
    if (saved.knowledgeBase?.folder === next.knowledgeBase?.folder) void jobs?.check(id as string);
    return next;
  });
  handle("agents:removeKnowledgeBase", 1, async (id) => {
    return store.setKnowledgeBase(id, null);
  });
  handle("agents:knowledgeBaseFiles", 1, async (id) => {
    const saved = await agent(id);
    if (!saved.knowledgeBase) return { status: "missing" };
    const listing = await listKnowledgeBaseFiles(saved.knowledgeBase.folder);
    const index = await store.readKnowledgeIndex(id as string);
    if (listing.status === "ok" && index?.folder === saved.knowledgeBase.folder) {
      for (const file of listing.files) {
        const entry = index.files[file.path];
        if (knowledgeFileUnchanged(file, entry)) file.status = entry.status;
      }
    }
    return listing;
  });
  for (const action of [
    "knowledgeBaseStatus",
    "checkKnowledgeBase",
    "reindexKnowledgeBase",
  ] as const) {
    handle(`agents:${action}`, 1, async (id) => {
      const saved = await agent(id);
      if (!saved.knowledgeBase) return { state: "none" };
      if (!jobs) return { state: "notIndexed" };
      return action === "knowledgeBaseStatus"
        ? jobs.status(id as string, saved)
        : jobs.check(id as string, action === "reindexKnowledgeBase");
    });
  }
}
