import { folderLock } from "./sessions/folder-lock.js";
import type { IpcMain, WebContents, shell } from "electron";
import type { ClaudeCli } from "./claude-cli.js";
import { storageHandler } from "./storage-ipc.js";

export const CLAUDE_INSTALL_URL = "https://docs.claude.com/en/docs/claude-code/setup";

export function registerClaudeHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  cli: Pick<ClaudeCli, "status" | "login" | "cancelLogin" | "saveToken" | "removeToken">,
  external: Pick<typeof shell, "openExternal">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("claude:folderLock", 0, async () => ({ locked: folderLock.locked }));
  handle("claude:status", 0, () => cli.status());
  handle("claude:login", 0, () => cli.login());
  handle("claude:cancelLogin", 0, () => cli.cancelLogin());
  handle("claude:saveToken", 1, (token) => cli.saveToken(token));
  handle("claude:removeToken", 0, () => cli.removeToken());
  handle("claude:openInstallGuide", 0, () => external.openExternal(CLAUDE_INSTALL_URL));
}
