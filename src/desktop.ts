import { createAgentTestRunner } from "./agent-tests/runner.js";
import { registerAgentTestsHandlers } from "./agent-tests/ipc.js";
import { KnowledgeJobs } from "./knowledge-jobs.js";
import { createWorkerEmbedder } from "./knowledge-embed.js";
import { KnowledgeSearch } from "./knowledge-search.js";
import { createWorkflowRunner } from "./workflow-runner.js";
import { WorkflowFileStore } from "./workflow-files.js";
import { registerWorkflowHandlers } from "./workflow-ipc.js";
import { createScheduleOutput } from "./schedule-output.js";
import { HeldStore } from "./guardrails/held-store.js";
import { registerGuardrailHandlers } from "./guardrails/guardrails-ipc.js";
import { createScheduler } from "./scheduler.js";
import { SchedulerStateStore } from "./scheduler-state.js";
import { TemplateFileStore } from "./template-files.js";
import { ProfileFileStore } from "./profile-files.js";
import { registerProfileHandlers } from "./profile-ipc.js";
import { registerTemplateHandlers } from "./template-ipc.js";
import { SettingsFileStore } from "./settings-files.js";
import { registerSettingsHandlers } from "./settings-ipc.js";
import { SessionFileStore } from "./session-files.js";
import { sweepSessionTempDirectories } from "./session-image-files.js";
import { createSessionRunner } from "./session-runner.js";
import { registerSessionHandlers } from "./session-ipc.js";
import { createSessionShareServer } from "./session-share-server.js";
import { registerSessionShareHandlers } from "./session-share-ipc.js";
import { registerSessionExportHandler } from "./session-export-ipc.js";
import { registerLinksHandlers } from "./links-ipc.js";
import type * as Electron from "electron";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { AgentFileStore } from "./agent-files.js";
import { registerAgentHandlers } from "./agent-ipc.js";
import { registerAgentTransferHandlers } from "./agent-transfer-ipc.js";
import { ProjectFileStore } from "./project-files.js";
import { registerProjectHandlers } from "./project-ipc.js";
import { ProjectEditorStore } from "./project-editor.js";
import { registerEditorHandlers } from "./project-editor-ipc.js";
import { registerContextFilesHandlers } from "./context-files-ipc.js";
import { ScheduleFileStore } from "./schedule-files.js";
import { registerScheduleHandlers } from "./schedule-ipc.js";
import { TeamFileStore } from "./team-files.js";
import { registerTeamHandlers, registerTeamRunHandler } from "./team-ipc.js";
import { createSystemKeychain } from "./keychain.js";
import { createClaudeCli } from "./claude-cli.js";
import { registerClaudeHandlers } from "./claude-ipc.js";
import { createCodexCli } from "./codex-cli.js";
import { registerCodexHandlers } from "./codex-ipc.js";
import { createGeminiKey } from "./gemini-key.js";
import { createGeminiCli } from "./gemini-cli.js";
import { registerGeminiHandlers } from "./gemini-ipc.js";
import { S } from "./strings.js";
import { createWebAccessServer } from "./web-access-server.js";
import { registerBrowserAccessHandlers } from "./browser-access-ipc.js";
import { storageRegistry } from "./storage-ipc.js";
import { allowAudioPermission } from "./media-permission.js";
import { devPageUrl, isSamePage } from "./dev-page.js";

type Desktop = Pick<
  typeof Electron,
  "app" | "BrowserWindow" | "Menu" | "dialog" | "ipcMain" | "shell" | "Notification"
>;

export async function runDesktop({
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  shell,
  Notification,
}: Desktop): Promise<void> {
  app.setName(S.app.name);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  void sweepSessionTempDirectories();
  let window: Electron.BrowserWindow | undefined;
  const notifications = new Set<Electron.Notification>();
  let closing = false;
  const foreground = () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  app.on("second-instance", foreground);
  app.on("window-all-closed", () => app.quit());
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (closing) app.exit(0);
      else app.quit();
    });
  }
  try {
    await app.whenReady();
    const root = app.getPath("userData");
    const keychain = createSystemKeychain();
    const settings = new SettingsFileStore(root, keychain);
    await settings.initialize();
    const profile = new ProfileFileStore(root);
    await profile.initialize();
    const store = new AgentFileStore(root, keychain);
    const claude = createClaudeCli({
      keychain,
      override: () => (settings.loadFailed ? null : settings.current.claudePath),
    });
    const codex = createCodexCli({
      override: () => (settings.loadFailed ? null : settings.current.codexPath),
    });
    const geminiKey = createGeminiKey({ keychain });
    const gemini = createGeminiCli({
      key: geminiKey,
      home: join(root, "gemini-home"),
      override: () => (settings.loadFailed ? null : settings.current.geminiPath),
    });
    const agentExists = (id: string) => store.has(id);
    const projects = new ProjectFileStore(root, agentExists);
    const templates = new TemplateFileStore(root);
    const teams = new TeamFileStore(root, agentExists);
    const workflows = new WorkflowFileStore(
      root,
      agentExists,
      async (id) => !!(await projects.get(id)),
      (id) => workflowRunner.isRunning(id),
    );
    const schedules = new ScheduleFileStore(root, { projects, keychain });
    const sessions = new SessionFileStore(root);
    const state = new SchedulerStateStore(root);
    const web = createWebAccessServer({
      registry: storageRegistry(ipcMain),
      uiDirectory: fileURLToPath(new URL("./ui/", import.meta.url)),
    });
    let browserAccess: ReturnType<typeof registerBrowserAccessHandlers> | undefined;
    const send = (channel: string, payload: unknown) => {
      if (window && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
      web.broadcast(channel, payload);
    };
    const held = new HeldStore(root, sessions, () => send("guardrails:heldChanged", undefined));
    const embedder = createWorkerEmbedder(join(root, "models"));
    const knowledge = new KnowledgeJobs(store, embedder, (event) =>
      send("agents:knowledgeBaseChanged", event),
    );
    const search = new KnowledgeSearch(store, embedder, { check: (id) => knowledge.check(id) });
    const sessionRunner = createSessionRunner({
      claudeCli: claude,
      codexCli: codex,
      geminiCli: gemini,
      agents: store,
      projects,
      sessions,
      workspace: await sessions.ensureWorkspace(),
      settings,
      knowledge: search,
    });
    const testRunner = createAgentTestRunner({
      agents: store,
      sessions,
      runner: sessionRunner,
      onProgress: (agentId, run, running, total) =>
        send("agentTests:progress", { agentId, run, running, total }),
    });
    const share = createSessionShareServer({
      onChanged: (status) => send("share:changed", status),
    });
    const scheduler = createScheduler({
      schedules,
      runner: sessionRunner,
      agents: store,
      projects,
      state,
      held,
      appendOutput: createScheduleOutput(root, projects),
      notify: ({ scheduleId, title, body }) => {
        if (!Notification.isSupported()) return;
        const notification = new Notification({ title, body });
        const release = () => {
          notifications.delete(notification);
        };
        notification.on("click", () => {
          release();
          foreground();
          void schedules
            .get(scheduleId)
            .then((schedule) => send("schedules:open", schedule ? scheduleId : null))
            .catch(() => send("schedules:open", null));
        });
        notification.on("close", release);
        notification.on("failed", release);
        notifications.add(notification);
        try {
          notification.show();
        } catch (error) {
          release();
          throw error;
        }
      },
      isWindowOpen: () => !!window && !window.isDestroyed(),
      onSessionEvent: (event) => send("sessions:event", event),
      onRunsChanged: (id) => send("schedules:runsChanged", id),
      onStatusChanged: (id) => send("schedules:statusChanged", id),
    });
    const workflowRunner = createWorkflowRunner({
      workflows,
      runner: sessionRunner,
      agents: store,
      projects,
      held,
      onRunChanged: (change) => send("workflows:run-changed", change),
      onSessionEvent: (event) => send("sessions:event", event),
    });
    let readyToQuit = false;
    app.on("before-quit", (event) => {
      if (readyToQuit) return;
      event.preventDefault();
      if (closing) {
        app.exit(0);
        return;
      }
      closing = true;
      const servicesStopped = [
        scheduler.stop(),
        workflowRunner.stop(),
        share.stop(),
        browserAccess?.stop() ?? web.stop(),
        knowledge.close(),
        embedder.close(),
      ];
      sessionRunner.stopAll();
      let idleTimer: ReturnType<typeof setInterval> | undefined;
      const sessionsStopped = new Promise<void>((resolve) => {
        if (!sessionRunner.busy()) {
          resolve();
          return;
        }
        idleTimer = setInterval(() => {
          if (!sessionRunner.busy()) resolve();
        }, 25);
      });
      const stopped = Promise.allSettled([...servicesStopped, sessionsStopped]);
      for (const cli of [claude, codex]) void cli.cancelLogin().catch(() => {});
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5_000);
      });
      const quit = () => {
        clearInterval(idleTimer);
        clearTimeout(timer);
        readyToQuit = true;
        app.quit();
      };
      void Promise.race([stopped, timeout]).then(quit, quit);
    });
    await Promise.all([
      store.initialize(),
      projects.initialize(),
      templates.initialize(),
      teams.initialize(),
      workflows.initialize(),
      schedules.initialize(),
      sessions.initialize(),
      state.initialize(),
      held.initialize(),
    ]);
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
    const devPage = devPageUrl(app.isPackaged, process.env.LOOM_DEV_URL);
    const page = devPage ?? new URL("./ui/index.html", import.meta.url);
    registerAgentTestsHandlers(ipcMain, window.webContents, store, testRunner);
    registerGuardrailHandlers(ipcMain, window.webContents, store, held, scheduler.deliverHeld);
    registerAgentHandlers(ipcMain, window.webContents, store, { window, dialog }, knowledge);
    registerAgentTransferHandlers(ipcMain, window.webContents, {
      agents: store,
      schedules,
      workflows,
      root,
      window,
      dialog,
    });
    registerProjectHandlers(ipcMain, window.webContents, projects, { window, dialog });
    registerEditorHandlers(ipcMain, window.webContents, new ProjectEditorStore(projects));
    registerContextFilesHandlers(ipcMain, window.webContents, { agent: store, project: projects });
    registerTemplateHandlers(ipcMain, window.webContents, templates);
    registerProfileHandlers(ipcMain, window.webContents, { profile, root, window, dialog });
    registerTeamHandlers(ipcMain, window.webContents, teams);
    registerTeamRunHandler(ipcMain, window.webContents, teams, store, sessionRunner, send);
    registerWorkflowHandlers(ipcMain, window.webContents, workflows, workflowRunner);
    registerScheduleHandlers(
      ipcMain,
      window.webContents,
      schedules,
      scheduler,
      () => Notification.isSupported(),
      { window, dialog },
    );
    registerClaudeHandlers(ipcMain, window.webContents, claude, shell);
    registerCodexHandlers(ipcMain, window.webContents, codex, shell);
    registerGeminiHandlers(ipcMain, window.webContents, geminiKey, shell);
    registerSessionHandlers(ipcMain, window.webContents, sessions, sessionRunner, send);
    registerSessionExportHandler(ipcMain, window.webContents, {
      sessions,
      window,
      dialog,
      BrowserWindow,
    });
    registerSessionShareHandlers(ipcMain, window.webContents, {
      sessions,
      share,
      isClosing: () => closing || !window || window.isDestroyed(),
    });
    window.once("closed", () => {
      void share.stop();
    });
    registerLinksHandlers(ipcMain, window.webContents, shell);
    registerSettingsHandlers(ipcMain, window.webContents, {
      settings,
      window,
      dialog,
      root,
      version: app.getVersion(),
      platform: process.platform,
      claude,
      codex,
      gemini,
      shell,
    });
    browserAccess = registerBrowserAccessHandlers(ipcMain, window.webContents, settings, web);
    await browserAccess.start();
    window.setMenu(null);
    window.on("page-title-updated", (event) => event.preventDefault());
    window.webContents.on("will-navigate", (event) => {
      if (!devPage || !isSamePage(devPage, event.url)) event.preventDefault();
    });
    window.webContents.on("will-redirect", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    const mainContents = window.webContents;
    mainContents.session.setPermissionRequestHandler((contents, permission, callback, details) =>
      callback(
        allowAudioPermission({
          mainContents,
          contents,
          permission,
          pageUrl: page.href,
          requestingUrl: details?.requestingUrl,
          requestingOrigin:
            details && "securityOrigin" in details ? details.securityOrigin : undefined,
          mediaTypes: details && "mediaTypes" in details ? details.mediaTypes : undefined,
          isMainFrame: details?.isMainFrame,
        }),
      ),
    );
    mainContents.session.setPermissionCheckHandler(
      (contents, permission, requestingOrigin, details) => {
        if (permission !== "media") return contents === mainContents;
        return allowAudioPermission({
          mainContents,
          contents,
          permission,
          pageUrl: page.href,
          requestingOrigin,
          requestingUrl: details?.requestingUrl,
          mediaTypes: details?.mediaType ? [details.mediaType] : undefined,
          isMainFrame: details?.isMainFrame,
        });
      },
    );
    const theme = settings.current.theme ?? "light";
    if (devPage) {
      const url = new URL(devPage);
      url.searchParams.set("theme", theme);
      await window.loadURL(url.href);
    } else await window.loadFile(fileURLToPath(page), { query: { theme } });
    if (!window.isDestroyed()) {
      window.show();
      await scheduler.start();
    }
  } catch {
    dialog.showErrorBox(S.app.name, S.app.openFailed);
    app.exit(1);
  }
}
