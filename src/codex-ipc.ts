import type { IpcMain, WebContents, shell } from "electron";
import type { CodexCli } from "./codex-cli.js";
import { storageHandler } from "./storage-ipc.js";

export const CODEX_INSTALL_URL = "https://github.com/openai/codex";

export function registerCodexHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  cli: Pick<CodexCli, "status" | "models" | "login" | "cancelLogin" | "logout">,
  external: Pick<typeof shell, "openExternal">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("codex:models", 0, () => cli.models());
  handle("codex:status", 0, () => cli.status());
  handle("codex:login", 0, () => cli.login());
  handle("codex:cancelLogin", 0, () => cli.cancelLogin());
  handle("codex:logout", 0, () => cli.logout());
  handle("codex:openInstallGuide", 0, () => external.openExternal(CODEX_INSTALL_URL));
}
