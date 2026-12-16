import type { IpcMain, WebContents, shell } from "electron";
import type { SettingsFileStore } from "./settings-files.js";
import type { SessionFileStore } from "./session-files.js";
import type { createSessionRunner } from "./session-runner.js";
import type { SettingsInfo } from "./settings/settings.js";
import { StorageError } from "./storage-result.js";
import { storageHandler } from "./storage-ipc.js";

export const RELEASES_URL = "https://github.com/G-Cristhian/Loom/releases";

export function registerSettingsHandlers(ipcMain: Pick<IpcMain, "handle">, contents: WebContents, options: {
  settings: SettingsFileStore; sessions: Pick<SessionFileStore, "clear">;
  sessionRunner: Pick<ReturnType<typeof createSessionRunner>, "busy">;
  root: string; version: string; platform: string;
  claude: { detected(): string | undefined }; codex: { detected(): string | undefined };
  shell: Pick<typeof shell, "openPath" | "openExternal">;
}): void {
  const { settings, sessions, sessionRunner } = options;
  const handle = storageHandler(ipcMain, contents);
  handle("settings:get", 0, () => settings.get());
  handle("settings:setTheme", 1, (theme) => settings.update({ theme }));
  handle("settings:setCliPath", 2, async (backend, path) => {
    if (backend !== "claude" && backend !== "codex") throw new StorageError("invalid");
    return settings.update({ [backend === "claude" ? "claudePath" : "codexPath"]: path });
  });
  handle("settings:info", 0, async (): Promise<SettingsInfo> => ({
    version: options.version, dataFolder: options.root, platform: options.platform,
    detected: { claude: options.claude.detected(), codex: options.codex.detected() },
  }));
  handle("settings:openDataFolder", 0, async () => {
    if (await options.shell.openPath(options.root)) throw new StorageError("storage");
  });
  handle("settings:openReleases", 0, () => options.shell.openExternal(RELEASES_URL));
  handle("sessions:clear", 0, async () => {
    if (sessionRunner.busy()) throw new StorageError("busy");
    await sessions.clear();
  });
}
