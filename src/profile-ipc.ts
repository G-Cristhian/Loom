import type { BrowserWindow, IpcMain, WebContents, dialog } from "electron";
import type { ProfileFileStore } from "./profile-files.js";
import { exportFilename, exportProfileData, profileStorage } from "./profile-data.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";

export function registerProfileHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  options: {
    profile: ProfileFileStore;
    root: string;
    window: BrowserWindow;
    dialog: Pick<typeof dialog, "showSaveDialog">;
  },
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("profile:get", 0, () => options.profile.get());
  handle("profile:save", 1, (input) => options.profile.save(input));
  handle("profile:storage", 0, () => profileStorage(options.root));
  handle("profile:export", 0, async () => {
    const result = await options.dialog.showSaveDialog(options.window, {
      defaultPath: exportFilename(),
      filters: [{ name: S.profile.zipArchive, extensions: ["zip"] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (result.canceled) return { canceled: true };
    if (!result.filePath) throw new StorageError("storage");
    await exportProfileData(options.root, result.filePath);
    return { canceled: false };
  });
}
