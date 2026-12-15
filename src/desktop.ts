import { join } from "node:path";
import { SessionFileStore } from "./session-files.js";
import { createSessionRunner } from "./session-runner.js";
import { registerSessionHandlers } from "./session-ipc.js";
import type * as Electron from "electron";
import { fileURLToPath } from "node:url";
import { AgentFileStore } from "./agent-files.js";
import { registerAgentHandlers } from "./agent-ipc.js";
import { ProjectFileStore } from "./project-files.js";
import { registerProjectHandlers } from "./project-ipc.js";
import { TeamFileStore } from "./team-files.js";
import { registerTeamHandlers } from "./team-ipc.js";
import { createSystemKeychain } from "./keychain.js";
import { createClaudeCli } from "./claude-cli.js";
import { registerClaudeHandlers } from "./claude-ipc.js";
import { createCodexCli } from "./codex-cli.js";
import { registerCodexHandlers } from "./codex-ipc.js";
import { S } from "./strings.js";

type Desktop = Pick<typeof Electron, "app" | "BrowserWindow" | "Menu" | "dialog" | "ipcMain" | "shell">;

export async function runDesktop({ app, BrowserWindow, Menu, dialog, ipcMain, shell }: Desktop): Promise<void> {
  app.setName(S.app.name);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  let window: Electron.BrowserWindow | undefined;
  app.on("second-instance", () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  // Like Codec, closing the window quits on every platform.
  app.on("window-all-closed", () => app.quit());
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => app.quit());
  }
  try {
    await app.whenReady();
    const root = app.getPath("userData");
    const keychain = createSystemKeychain();
    const store = new AgentFileStore(root, keychain);
    const claude = createClaudeCli({ keychain });
    const codex = createCodexCli();
    const agentExists = (id: string) => store.has(id);
    const projects = new ProjectFileStore(root, agentExists);
    const teams = new TeamFileStore(root, agentExists);
    const sessions = new SessionFileStore(root);
    const sessionRunner = createSessionRunner({ claudeCli: claude, codexCli: codex, agents: store, projects, sessions,
      workspace: join(root, "session-workspace") });
    app.on("before-quit", () => {
      sessionRunner.stopAll();
      for (const cli of [claude, codex]) void cli.cancelLogin().catch(() => {});
    });
    await Promise.all([store.initialize(), projects.initialize(), teams.initialize(), sessions.initialize()]);
    Menu.setApplicationMenu(null);
    window = new BrowserWindow({
      title: S.app.name,
      width: 1200,
      height: 820,
      minWidth: 720,
      minHeight: 520,
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const page = new URL("./ui/index.html", import.meta.url);
    registerAgentHandlers(ipcMain, window.webContents, store);
    registerProjectHandlers(ipcMain, window.webContents, projects);
    registerTeamHandlers(ipcMain, window.webContents, teams);
    registerClaudeHandlers(ipcMain, window.webContents, claude, shell);
    registerCodexHandlers(ipcMain, window.webContents, codex, shell);
    registerSessionHandlers(ipcMain, window.webContents, sessions, sessionRunner);
    window.setMenu(null);
    window.on("page-title-updated", (event) => event.preventDefault());
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("will-redirect", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    await window.loadFile(fileURLToPath(page));
    if (!window.isDestroyed()) window.show();
  } catch {
    dialog.showErrorBox(S.app.name, S.app.openFailed);
    app.exit(1);
  }
}
