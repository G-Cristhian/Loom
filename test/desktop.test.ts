import { WorkflowFileStore } from "../src/workflow-files.js";
import * as embedModule from "../src/knowledge-embed.js";
import { fakeEmbedder } from "./knowledge-embed-fixtures.js";
import * as workflowRunnerModule from "../src/workflow-runner.js";
import { pausedWorkflowRun, workflowInput, workflowRun } from "./workflow-fixtures.js";
import * as shareModule from "../src/session-share-server.js";
import * as schedulerModule from "../src/scheduler.js";
import { createCliRunner } from "../src/cli-runner.js";
import * as sessionModule from "../src/session-runner.js";
import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fakeKeychain } from "./agent-fixtures.js";
import * as claudeModule from "../src/claude-cli.js";
import * as codexModule from "../src/codex-cli.js";
import { claudeFixture, codexFixture, geminiFixture, cliFixture } from "./cli-fixtures.js";
import * as keychainModule from "../src/keychain.js";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import * as geminiModule from "../src/gemini-cli.js";
import * as imageFiles from "../src/session-image-files.js";
import { runDesktop } from "../src/desktop.js";
import { scheduleInput } from "./schedule-fixtures.js";
import { S } from "../src/strings.js";
import { pathToFileURL } from "node:url";

let root: string;
let createScheduler: MockInstance<typeof schedulerModule.createScheduler>;

function fixture() {
  const paths = new Map([["userData", join(root, "Loom")]]);
  const app = Object.assign(new EventEmitter(), {
    setName: vi.fn(),
    getVersion: vi.fn(() => "0.1.0"),
    getPath: vi.fn((name: string) => {
      const path = paths.get(name);
      if (!path) throw new Error("Unexpected path lookup");
      return path;
    }),
    requestSingleInstanceLock: vi.fn(() => true),
    whenReady: vi.fn(async () => {}),
    quit: vi.fn(),
    exit: vi.fn(),
  });
  const loadFile = vi.fn(async (_path: string, _options: { query: { theme: string } }) => {});
  class Window extends EventEmitter {
    static instances: Window[] = [];
    webContents = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      isDestroyed: () => this.destroyed,
      mainFrame: { url: "" },
      setWindowOpenHandler: vi.fn(),
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
    });
    destroyed = false;
    minimized = false;
    isDestroyed = () => this.destroyed;
    isMinimized = () => this.minimized;
    restore = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    setMenu = vi.fn();
    loadFile = loadFile;
    constructor(public options: Record<string, unknown>) {
      super();
      Window.instances.push(this);
    }
  }
  class Notification extends EventEmitter {
    static isSupported = vi.fn(() => true);
    static instances: Notification[] = [];
    show = vi.fn();
    constructor(public options: { title: string; body: string }) {
      super();
      Notification.instances.push(this);
    }
  }
  const Menu = { setApplicationMenu: vi.fn() };
  const dialog = {
    showErrorBox: vi.fn(),
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
  };
  const ipcMain = {
    handle: vi.fn<(channel: string, handler: (...args: unknown[]) => unknown) => void>(),
  };
  const shell = { openExternal: vi.fn(async () => {}) };
  const electron = {
    Notification,
    app,
    BrowserWindow: Window,
    Menu,
    dialog,
    ipcMain,
    shell,
  } as unknown as Parameters<typeof runDesktop>[0];
  return { Notification, app, Window, Menu, dialog, loadFile, electron, ipcMain };
}

const signals = ["SIGINT", "SIGTERM"] as const;
let originalSignals: Map<NodeJS.Signals, NodeJS.SignalsListener[]>;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-desktop-"));
  vi.spyOn(embedModule, "createWorkerEmbedder").mockReturnValue(fakeEmbedder());
  vi.spyOn(imageFiles, "sweepSessionTempDirectories").mockResolvedValue();
  vi.spyOn(keychainModule, "createSystemKeychain").mockReturnValue(fakeKeychain());
  vi.spyOn(claudeModule, "createClaudeCli").mockReturnValue(claudeFixture().cli);
  vi.spyOn(codexModule, "createCodexCli").mockReturnValue(codexFixture().cli);
  vi.spyOn(geminiModule, "createGeminiCli").mockReturnValue(geminiFixture().cli);
  createScheduler = vi.spyOn(schedulerModule, "createScheduler");
  originalSignals = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
});
afterEach(async () => {
  for (const result of createScheduler.mock.results)
    if (result.type === "return") result.value.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
  for (const [signal, original] of originalSignals) {
    for (const listener of process.listeners(signal)) {
      if (!original.includes(listener)) process.removeListener(signal, listener);
    }
  }
});

it("opens the local shell in an isolated window and handles desktop lifecycle", async () => {
  const f = fixture();
  const createRunner = vi.spyOn(sessionModule, "createSessionRunner");
  const opening = runDesktop(f.electron);
  f.app.emit("second-instance");
  await opening;
  expect(embedModule.createWorkerEmbedder).toHaveBeenCalledExactlyOnceWith(
    join(root, "Loom", "models"),
  );
  const embedder = vi.mocked(embedModule.createWorkerEmbedder).mock.results[0].value;
  expect(embedder.embed).not.toHaveBeenCalled();
  const window = f.Window.instances[0];
  const stopScheduler = vi.spyOn(createScheduler.mock.results[0].value, "stop");
  const stopAll = vi.spyOn(createRunner.mock.results[0].value, "stopAll");
  expect(createRunner.mock.calls[0][0].geminiCli).toBe(
    vi.mocked(geminiModule.createGeminiCli).mock.results[0].value,
  );
  const cancelClaude = vi.spyOn(
    vi.mocked(claudeModule.createClaudeCli).mock.results[0].value,
    "cancelLogin",
  );
  const cancelCodex = vi.spyOn(
    vi.mocked(codexModule.createCodexCli).mock.results[0].value,
    "cancelLogin",
  );
  const schedulerOptions = createScheduler.mock.calls[0][0];
  expect(schedulerOptions.isWindowOpen()).toBe(true);
  schedulerOptions.onSessionEvent?.({ type: "started", sessionId: "scheduled-session" });
  schedulerOptions.onRunsChanged?.("daily-review");
  schedulerOptions.onStatusChanged?.("daily-review");
  expect(window.webContents.send.mock.calls).toEqual([
    ["sessions:event", { type: "started", sessionId: "scheduled-session" }],
    ["schedules:runsChanged", "daily-review"],
    ["schedules:statusChanged", "daily-review"],
  ]);
  const quitting = { preventDefault: vi.fn() };
  f.app.emit("before-quit", quitting);
  expect(quitting.preventDefault).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(f.app.quit).toHaveBeenCalledOnce());
  f.app.quit.mockClear();
  expect(stopAll).toHaveBeenCalledOnce();
  expect(stopScheduler).toHaveBeenCalledOnce();
  expect(embedder.close).toHaveBeenCalledOnce();
  expect(stopScheduler.mock.invocationCallOrder[0]).toBeLessThan(
    stopAll.mock.invocationCallOrder[0],
  );
  expect(cancelClaude).toHaveBeenCalledOnce();
  expect(cancelCodex).toHaveBeenCalledOnce();
  expect(f.app.setName).toHaveBeenCalledWith(S.app.name);
  const manifest = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  expect(manifest.productName).toBe("Loom");
  expect(S.app.name).toBe(manifest.productName);
  expect(f.app.getPath).toHaveBeenCalledExactlyOnceWith("userData");
  expect(f.app.requestSingleInstanceLock.mock.invocationCallOrder[0]).toBeLessThan(
    f.app.whenReady.mock.invocationCallOrder[0],
  );
  expect(await fs.readdir(join(root, "Loom"))).toEqual([
    "agents",
    "held",
    "projects",
    "scheduler.json",
    "schedules",
    "session-workspace",
    "sessions",
    "teams",
    "templates",
    "workflows",
  ]);
  expect(await fs.readdir(join(root, "Loom", "projects"))).toEqual([]);
  expect(await fs.readdir(join(root, "Loom", "teams"))).toEqual([]);
  expect(await fs.readdir(join(root, "Loom", "schedules"))).toEqual([]);
  expect(await fs.readdir(join(root, "Loom", "templates"))).toEqual([]);
  expect(f.ipcMain.handle.mock.calls.map(([name]) => name)).toEqual([
    "agentTests:list",
    "agentTests:save",
    "agentTests:history",
    "agentTests:run",
    "agentTests:status",
    "agentTests:cancel",
    "guardrails:validateRegex",
    "guardrails:saveAgentRules",
    "guardrails:listHeld",
    "guardrails:approve",
    "guardrails:discard",
    "agents:versions",
    "agents:version",
    "agents:restore",
    "agents:list",
    "agents:save",
    "agents:delete",
    "agents:readMemory",
    "agents:saveMemory",
    "agents:addContextFiles",
    "agents:removeContextFile",
    "agents:chooseKnowledgeBase",
    "agents:removeKnowledgeBase",
    "agents:knowledgeBaseFiles",
    "agents:knowledgeBaseStatus",
    "agents:checkKnowledgeBase",
    "agents:reindexKnowledgeBase",
    "agents:export",
    "agents:pickImport",
    "agents:previewImport",
    "agents:import",
    "projects:list",
    "projects:create",
    "projects:update",
    "projects:setAgents",
    "projects:delete",
    "projects:addContextFiles",
    "projects:removeContextFile",
    "editor:list",
    "editor:read",
    "editor:write",
    "contextFiles:status",
    "templates:list",
    "templates:save",
    "templates:delete",
    "profile:get",
    "profile:save",
    "profile:storage",
    "profile:export",
    "teams:list",
    "teams:create",
    "teams:update",
    "teams:delete",
    "teams:start",
    "workflows:run",
    "workflows:continue",
    "workflows:stop",
    "workflows:listRuns",
    "workflows:list",
    "workflows:create",
    "workflows:update",
    "workflows:delete",
    "schedules:chooseFolder",
    "schedules:notificationsSupported",
    "schedules:keychainAvailable",
    "schedules:list",
    "schedules:create",
    "schedules:update",
    "schedules:setEnabled",
    "schedules:delete",
    "schedules:listRuns",
    "schedules:runNow",
    "schedules:skipNext",
    "schedules:status",
    "claude:folderLock",
    "claude:status",
    "claude:login",
    "claude:cancelLogin",
    "claude:saveToken",
    "claude:removeToken",
    "claude:openInstallGuide",
    "codex:models",
    "codex:status",
    "codex:login",
    "codex:cancelLogin",
    "codex:logout",
    "codex:openInstallGuide",
    "gemini:status",
    "gemini:save",
    "gemini:remove",
    "gemini:openKeyPage",
    "gemini:openInstallGuide",
    "sessions:clear",
    "sessions:list",
    "sessions:search",
    "sessions:get",
    "sessions:trace",
    "sessions:attachment",
    "sessions:updateMemory",
    "sessions:stop",
    "sessions:send",
    "sessions:test",
    "sessions:stopTest",
    "sessions:setTags",
    "sessions:export",
    "share:start",
    "share:stop",
    "share:status",
    "links:open",
    "settings:get",
    "settings:setGuardrails",
    "settings:setTheme",
    "settings:chooseCliPath",
    "settings:resetCliPath",
    "settings:info",
    "settings:openDataFolder",
    "settings:openReleases",
    "browserAccess:get",
    "browserAccess:revealPasscode",
    "browserAccess:createLink",
    "browserAccess:set",
    "browserAccess:newPasscode",
  ]);
  expect(Math.max(...f.ipcMain.handle.mock.invocationCallOrder)).toBeLessThan(
    f.loadFile.mock.invocationCallOrder[0],
  );
  const openLink = f.ipcMain.handle.mock.calls.find(([channel]) => channel === "links:open")![1];
  expect(
    await openLink(
      { sender: window.webContents, senderFrame: window.webContents.mainFrame },
      "https://example.com",
    ),
  ).toEqual({ ok: true, value: undefined });
  expect(f.electron.shell.openExternal).toHaveBeenCalledExactlyOnceWith("https://example.com/");
  expect(window.options).toEqual({
    title: S.app.name,
    width: 1200,
    height: 820,
    minWidth: 720,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: expect.stringMatching(/\/preload\.cjs$/),
    },
  });
  expect(window.loadFile).toHaveBeenCalledWith(expect.stringMatching(/\/ui\/index\.html$/), {
    query: { theme: "light" },
  });
  expect(window.show).toHaveBeenCalledOnce();
  expect(f.Menu.setApplicationMenu).toHaveBeenCalledWith(null);
  expect(window.setMenu).toHaveBeenCalledWith(null);
  const title = { preventDefault: vi.fn() };
  window.emit("page-title-updated", title);
  expect(title.preventDefault).toHaveBeenCalledOnce();
  for (const name of ["will-navigate", "will-redirect"]) {
    const event = { preventDefault: vi.fn() };
    window.webContents.emit(name, event, "https://example.com/");
    expect(event.preventDefault).toHaveBeenCalledOnce();
  }
  const popup = window.webContents.setWindowOpenHandler.mock.calls[0][0];
  expect(popup()).toEqual({ action: "deny" });
  const permission = vi.fn();
  window.webContents.session.setPermissionRequestHandler.mock.calls[0][0](
    null,
    "camera",
    permission,
  );
  expect(permission).toHaveBeenCalledWith(false);
  window.minimized = true;
  f.app.emit("second-instance");
  expect(window.restore).toHaveBeenCalledOnce();
  expect(window.focus).toHaveBeenCalledOnce();
  expect(f.Window.instances).toHaveLength(1);
  window.destroyed = true;
  expect(schedulerOptions.isWindowOpen()).toBe(false);
  schedulerOptions.onRunsChanged?.("daily-review");
  schedulerOptions.onStatusChanged?.("daily-review");
  expect(window.webContents.send).toHaveBeenCalledTimes(4);
  f.app.emit("second-instance");
  expect(window.focus).toHaveBeenCalledOnce();
  f.app.emit("window-all-closed");
  expect(f.app.quit).toHaveBeenCalledOnce();
  for (const signal of signals) process.emit(signal);
  expect(f.app.quit).toHaveBeenCalledOnce();
  expect(f.app.exit.mock.calls).toEqual([[0], [0]]);
  expect(f.dialog.showErrorBox).not.toHaveBeenCalled();
});

it("quits before readiness or window creation when the single-instance lock fails", async () => {
  const f = fixture();
  f.app.requestSingleInstanceLock.mockReturnValue(false);
  await runDesktop(f.electron);
  expect(f.app.quit).toHaveBeenCalledOnce();
  expect(f.app.whenReady).not.toHaveBeenCalled();
  expect(f.Window.instances).toHaveLength(0);
  expect(f.loadFile).not.toHaveBeenCalled();
  expect(f.dialog.showErrorBox).not.toHaveBeenCalled();
});

it("restricts media checks and requests to main-page audio while preserving other main-window checks", async () => {
  const f = fixture();
  await runDesktop(f.electron);
  const contents = f.Window.instances[0].webContents;
  const request = contents.session.setPermissionRequestHandler.mock.calls[0][0];
  const check = contents.session.setPermissionCheckHandler.mock.calls[0][0];
  expect(contents.session.setPermissionCheckHandler.mock.invocationCallOrder[0]).toBeLessThan(
    f.loadFile.mock.invocationCallOrder[0],
  );
  const page = pathToFileURL(f.loadFile.mock.calls[0][0]).href;
  const base = {
    contents,
    permission: "media",
    requestingUrl: `${page}?theme=dark#/sessions/new`,
    origin: "file://",
    mediaTypes: ["audio"],
    mediaType: "audio",
    isMainFrame: true,
    allowed: true,
  };
  const cases = [
    base,
    { ...base, isMainFrame: false, allowed: false },
    { ...base, mediaTypes: ["video"], mediaType: "video", allowed: false },
    { ...base, mediaTypes: ["audio", "video"], mediaType: "unknown", allowed: false },
    { ...base, mediaTypes: [], mediaType: undefined, allowed: false },
    { ...base, mediaTypes: undefined, mediaType: "unknown", allowed: false },
    {
      ...base,
      requestingUrl: "https://example.com/",
      origin: "https://example.com",
      allowed: false,
    },
    { ...base, requestingUrl: "file:///tmp/other.html", allowed: false },
    { ...base, requestingUrl: undefined, allowed: false },
    { ...base, origin: "https://example.com", allowed: false },
    { ...base, contents: null, allowed: false },
    { ...base, contents: new f.Window({}).webContents, allowed: false },
  ];
  for (const row of cases) {
    const callback = vi.fn();
    request(row.contents, row.permission, callback, {
      isMainFrame: row.isMainFrame,
      requestingUrl: row.requestingUrl,
      securityOrigin: row.origin,
      mediaTypes: row.mediaTypes,
    });
    expect(callback).toHaveBeenCalledExactlyOnceWith(row.allowed);
    expect(
      check(row.contents, row.permission, row.origin, {
        isMainFrame: row.isMainFrame,
        requestingUrl: row.requestingUrl,
        mediaType: row.mediaType,
      }),
    ).toBe(row.allowed);
  }
  for (const permission of [
    "clipboard-sanitized-write",
    "geolocation",
    "notifications",
    "display-capture",
    "camera",
  ]) {
    for (const sender of [contents, new f.Window({}).webContents, null]) {
      const callback = vi.fn();
      const details = {
        isMainFrame: true,
        requestingUrl: base.requestingUrl,
        mediaTypes: ["audio"],
      };
      request(sender, permission, callback, details);
      expect(callback).toHaveBeenCalledExactlyOnceWith(false);
      expect(check(sender, permission, base.origin, details)).toBe(sender === contents);
    }
  }
});

it("reports a failed load with fixed wording and exits without showing the window", async () => {
  const f = fixture();
  f.loadFile.mockRejectedValue(new Error("private load details"));
  await runDesktop(f.electron);
  expect(f.dialog.showErrorBox).toHaveBeenCalledExactlyOnceWith(S.app.name, S.app.openFailed);
  expect(f.app.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(f.Window.instances[0].show).not.toHaveBeenCalled();
});

it("reports a data-directory startup failure without opening a window", async () => {
  const f = fixture();
  await fs.writeFile(join(root, "Loom"), "Not a directory");
  await runDesktop(f.electron);
  expect(f.app.whenReady).toHaveBeenCalledOnce();
  expect(f.Window.instances).toHaveLength(0);
  expect(f.dialog.showErrorBox).toHaveBeenCalledExactlyOnceWith(S.app.name, S.app.openFailed);
  expect(f.app.exit).toHaveBeenCalledWith(1);
});

it("loads persisted overrides before constructing CLIs and keeps their callbacks current after IPC saves", async () => {
  const data = join(root, "Loom");
  await fs.mkdir(data);
  const command = join(root, "fixture-cli");
  await fs.writeFile(command, "fake", { mode: 0o700 });
  await fs.writeFile(
    join(data, "settings.json"),
    JSON.stringify({ theme: "dark", claudePath: command, geminiPath: command }),
  );
  const f = fixture();
  await runDesktop(f.electron);
  const claudeOptions = vi.mocked(claudeModule.createClaudeCli).mock.calls.at(-1)![0];
  const codexOptions = vi.mocked(codexModule.createCodexCli).mock.calls.at(-1)![0];
  const geminiOptions = vi.mocked(geminiModule.createGeminiCli).mock.calls.at(-1)![0];
  expect(geminiOptions.override?.()).toBe(command);
  expect(geminiOptions.home).toBe(join(data, "gemini-home"));
  expect(claudeOptions.override?.()).toBe(command);
  expect(codexOptions?.override?.()).toBeUndefined();
  const contents = f.Window.instances[0].webContents;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const saveKey = f.ipcMain.handle.mock.calls.find(([channel]) => channel === "gemini:save")![1];
  expect(await saveKey(event, "test-key-123")).toMatchObject({ ok: true });
  expect(await geminiOptions.key.key()).toBe("test-key-123");
  const choose = f.ipcMain.handle.mock.calls.find(
    ([channel]) => channel === "settings:chooseCliPath",
  )![1];
  const reset = f.ipcMain.handle.mock.calls.find(
    ([channel]) => channel === "settings:resetCliPath",
  )![1];
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [command] });
  expect(await choose(event, "codex")).toMatchObject({ ok: true });
  expect(codexOptions?.override?.()).toBe(command);
  expect(await reset(event, "gemini")).toMatchObject({ ok: true });
  expect(geminiOptions.override?.()).toBeUndefined();
  expect(await reset(event, "claude")).toMatchObject({ ok: true });
  expect(claudeOptions.override?.()).toBeUndefined();
  expect(f.loadFile.mock.calls[0][1]).toEqual({ query: { theme: "dark" } });
  expect(f.dialog.showErrorBox).not.toHaveBeenCalled();
});

it.each(["auto", "light", "dark", "bad", undefined])(
  "passes saved theme %s in the startup query",
  async (theme) => {
    const data = join(root, "Loom");
    await fs.mkdir(data);
    await fs.writeFile(join(data, "settings.json"), JSON.stringify({ theme }));
    const f = fixture();
    await runDesktop(f.electron);
    expect(f.loadFile.mock.calls[0][1]).toEqual({
      query: { theme: theme === "auto" || theme === "dark" ? theme : "light" },
    });
  },
);

it.each(["EACCES", "directory", "symlink"])(
  "opens with a light theme and blocks all CLI lookups on settings %s",
  async (kind) => {
    const data = join(root, "Loom");
    await fs.mkdir(data);
    const path = join(data, "settings.json");
    if (kind === "directory") await fs.mkdir(path);
    else if (kind === "symlink") {
      await fs.writeFile(join(root, "target"), '{"theme":"dark"}');
      await fs.symlink(join(root, "target"), path);
    } else {
      await fs.writeFile(path, "{}");
      vi.spyOn(fs, "readFile").mockRejectedValueOnce(
        Object.assign(new Error("private failure"), { code: "EACCES" }),
      );
    }
    const f = fixture();
    await runDesktop(f.electron);
    expect(f.Window.instances[0].show).toHaveBeenCalledOnce();
    expect(f.dialog.showErrorBox).not.toHaveBeenCalled();
    expect(f.loadFile.mock.calls[0][1]).toEqual({ query: { theme: "light" } });
    for (const factory of [
      claudeModule.createClaudeCli,
      codexModule.createCodexCli,
      geminiModule.createGeminiCli,
    ]) {
      const options = vi.mocked(factory).mock.calls.at(-1)![0];
      expect(options?.override?.()).toBeNull();
      const cli = cliFixture();
      const runner = createCliRunner({
        ...cli.options,
        command: "fixture-cli",
        loginArgs: [],
        override: options?.override,
      });
      expect(runner.resolve()).toBeUndefined();
      expect(cli.onPath).not.toHaveBeenCalled();
    }
  },
);

it.each(["broken", "unreadable"])(
  "starts normally when profile.json is %s and returns the load hint flag",
  async (kind) => {
    const data = join(root, "Loom");
    await fs.mkdir(data);
    const profilePath = join(data, "profile.json");
    await fs.writeFile(profilePath, kind === "broken" ? "broken JSON" : "{}");
    if (kind === "unreadable") {
      const read = fs.readFile.bind(fs);
      vi.spyOn(fs, "readFile").mockImplementation((...args) => {
        if (args[0] === profilePath)
          return Promise.reject(Object.assign(new Error("private failure"), { code: "EACCES" }));
        return read(...args);
      });
    }
    const f = fixture();
    await runDesktop(f.electron);
    expect(f.Window.instances[0].show).toHaveBeenCalledOnce();
    expect(f.dialog.showErrorBox).not.toHaveBeenCalled();
    const contents = f.Window.instances[0].webContents;
    const get = f.ipcMain.handle.mock.calls.find(([channel]) => channel === "profile:get")![1];
    expect(await get({ sender: contents, senderFrame: contents.mainFrame })).toEqual({
      ok: true,
      value: { loadFailed: true },
    });
  },
);

it("defers quitting until scheduled log writes settle", async () => {
  const f = fixture();
  let resolve!: () => void;
  const pending = new Promise<void>((done) => {
    resolve = done;
  });
  const scheduler = {
    ...schedulerControls(),
    start: vi.fn(async () => {}),
    stop: vi.fn(() => pending),
  };
  createScheduler.mockReturnValueOnce(scheduler);
  const createRunner = vi.spyOn(sessionModule, "createSessionRunner");
  await runDesktop(f.electron);
  const stopAll = vi.spyOn(createRunner.mock.results[0].value, "stopAll");
  const event = { preventDefault: vi.fn() };
  f.app.emit("before-quit", event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(scheduler.stop).toHaveBeenCalledOnce();
  expect(stopAll).toHaveBeenCalledOnce();
  expect(f.app.quit).not.toHaveBeenCalled();
  resolve();
  await vi.waitFor(() => expect(f.app.quit).toHaveBeenCalledOnce());
  event.preventDefault.mockClear();
  f.app.emit("before-quit", event);
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(stopAll).toHaveBeenCalledOnce();
});
it("finishes quitting after five seconds even if scheduler stop never resolves", async () => {
  vi.useFakeTimers();
  createScheduler.mockReturnValueOnce({
    ...schedulerControls(),
    start: vi.fn(async () => {}),
    stop: vi.fn(() => new Promise<void>(() => {})),
  });
  const f = fixture();
  await runDesktop(f.electron);
  f.app.emit("before-quit", { preventDefault: vi.fn() });
  await vi.advanceTimersByTimeAsync(4999);
  expect(f.app.quit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.app.quit).toHaveBeenCalledOnce();
  const event = { preventDefault: vi.fn() };
  f.app.emit("before-quit", event);
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it.each(["before-quit", "SIGINT", "SIGTERM"] as const)(
  "exits immediately on %s while closing",
  async (request) => {
    vi.useFakeTimers();
    const scheduler = {
      ...schedulerControls(),
      start: vi.fn(async () => {}),
      stop: vi.fn(() => new Promise<void>(() => {})),
    };
    createScheduler.mockReturnValueOnce(scheduler);
    const f = fixture();
    await runDesktop(f.electron);
    f.app.emit("before-quit", { preventDefault: vi.fn() });
    if (request === "before-quit") f.app.emit(request, { preventDefault: vi.fn() });
    else
      for (const listener of process.listeners(request))
        if (!originalSignals.get(request)?.includes(listener)) listener(request);
    expect(f.app.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(scheduler.stop).toHaveBeenCalledOnce();
  },
);

function schedulerControls(): Pick<
  ReturnType<typeof schedulerModule.createScheduler>,
  "runNow" | "skipNext" | "status" | "scheduleChanged" | "idle" | "deliverHeld"
> {
  return {
    deliverHeld: vi.fn(async () => undefined),
    idle: vi.fn(async () => {}),
    scheduleChanged: vi.fn(async () => {}),
    runNow: vi.fn(async () => ({ ok: true }) as const),
    skipNext: vi.fn(async () => ({ ok: false, reason: "noUpcomingSlot" }) as const),
    status: vi.fn(async () => ({ running: false })),
  };
}

it.each([false, true])(
  "notification clicks restore the window and route to history, deleted: %s",
  async (deleted) => {
    const f = fixture();
    await runDesktop(f.electron);
    const options = createScheduler.mock.calls[0][0];
    const schedules = options.schedules as import("../src/schedule-files.js").ScheduleFileStore;
    const saved = await schedules.create(scheduleInput());
    options.notify!({ scheduleId: saved.id, title: saved.name, body: "A preview" });
    const notification = f.Notification.instances[0];
    expect(notification.options).toEqual({ title: saved.name, body: "A preview" });
    expect(notification.show).toHaveBeenCalledOnce();
    if (deleted) await schedules.delete(saved.id);
    const window = f.Window.instances[0];
    window.minimized = true;
    window.show.mockClear();
    notification.emit("click");
    await vi.waitFor(() =>
      expect(window.webContents.send).toHaveBeenCalledWith(
        "schedules:open",
        deleted ? null : saved.id,
      ),
    );
    expect(window.restore).toHaveBeenCalledOnce();
    expect(window.show).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
  },
);
it("exposes unsupported notifications through IPC and sends nothing", async () => {
  const f = fixture();
  f.Notification.isSupported.mockReturnValue(false);
  await runDesktop(f.electron);
  createScheduler.mock.calls[0][0].notify!({
    scheduleId: "review",
    title: "Review",
    body: "Preview",
  });
  expect(f.Notification.instances).toEqual([]);
  const handler = f.ipcMain.handle.mock.calls.find(
    ([channel]) => channel === "schedules:notificationsSupported",
  )!;
  const contents = f.Window.instances[0].webContents;
  expect(await handler[1]({ sender: contents, senderFrame: contents.mainFrame })).toEqual({
    ok: true,
    value: false,
  });
});
it.each(["click", "close", "failed"])(
  "holds shown notifications until %s and releases only that instance",
  async (event) => {
    const f = fixture();
    await runDesktop(f.electron);
    const notify = createScheduler.mock.calls[0][0].notify!;
    const add = vi.spyOn(Set.prototype, "add");
    notify({ scheduleId: "review", title: "Review", body: "First" });
    notify({ scheduleId: "review", title: "Review", body: "Second" });
    const [first, second] = f.Notification.instances;
    const held = add.mock.contexts[add.mock.calls.findIndex(([value]) => value === first)] as Set<
      InstanceType<typeof f.Notification>
    >;
    add.mockRestore();
    expect(first.show).toHaveBeenCalledOnce();
    expect(second.show).toHaveBeenCalledOnce();
    expect(held).toBeInstanceOf(Set);
    expect(held.has(first)).toBe(true);
    expect(held.has(second)).toBe(true);
    first.emit(event);
    expect(held.has(first)).toBe(false);
    expect(held.has(second)).toBe(true);
    second.emit(event);
    expect(held.size).toBe(0);
    if (event === "click")
      await vi.waitFor(() =>
        expect(f.Window.instances[0].webContents.send).toHaveBeenCalledTimes(2),
      );
  },
);

it("forwards workflow and session events and waits for workflow saves within the shared quit cap", async () => {
  vi.useFakeTimers();
  const workflow = {
    continue: vi.fn(),
    stopRun: vi.fn(),
    run: vi.fn(async () => ({ ok: true as const, runId: "run-one" })),
    isRunning: vi.fn(() => false),
    stop: vi.fn(() => new Promise<void>(() => {})),
  };
  const createWorkflowRunner = vi
    .spyOn(workflowRunnerModule, "createWorkflowRunner")
    .mockReturnValueOnce(workflow);
  const createRunner = vi.spyOn(sessionModule, "createSessionRunner");
  const f = fixture();
  await runDesktop(f.electron);
  const options = createWorkflowRunner.mock.calls[0][0];
  const contents = f.Window.instances[0].webContents;
  const change = { workflowId: "review", run: workflowRun() };
  options.onRunChanged!(change);
  expect(contents.send).toHaveBeenCalledWith("workflows:run-changed", change);
  const event = { type: "started" as const, sessionId: "session-one" };
  options.onSessionEvent!(event);
  expect(contents.send).toHaveBeenCalledWith("sessions:event", event);
  const stopAll = vi.spyOn(createRunner.mock.results[0].value, "stopAll");
  f.app.emit("before-quit", { preventDefault: vi.fn() });
  expect(workflow.stop).toHaveBeenCalledOnce();
  expect(stopAll).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(4999);
  expect(f.app.quit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.app.quit).toHaveBeenCalledOnce();
});

it("wires the workflow runner into the delete guard and returns busy through desktop IPC", async () => {
  const workflow = {
    continue: vi.fn(),
    stopRun: vi.fn(),
    run: vi.fn(),
    isRunning: vi.fn(() => true),
    stop: vi.fn(async () => {}),
  };
  vi.spyOn(workflowRunnerModule, "createWorkflowRunner").mockReturnValueOnce(workflow);
  const f = fixture();
  await runDesktop(f.electron);
  const handler = f.ipcMain.handle.mock.calls.find(([channel]) => channel === "workflows:delete")!;
  const contents = f.Window.instances[0].webContents;
  expect(await handler[1]({ sender: contents, senderFrame: contents.mainFrame }, "review")).toEqual(
    { ok: false, code: "busy" },
  );
  expect(workflow.isRunning).toHaveBeenCalledWith("review");
  workflow.isRunning.mockReturnValue(false);
  expect(await handler[1]({ sender: contents, senderFrame: contents.mainFrame }, "review")).toEqual(
    { ok: true, value: undefined },
  );
});

it("refuses deleting a paused workflow after restart through desktop IPC and allows it after Stop", async () => {
  const workflows = new WorkflowFileStore(
    join(root, "Loom"),
    async () => true,
    async () => true,
    () => false,
  );
  await workflows.initialize();
  const saved = await workflows.create(workflowInput());
  const paused = pausedWorkflowRun();
  await workflows.writeRun(saved.id, paused, saved.createdAt);
  const f = fixture();
  await runDesktop(f.electron);
  const contents = f.Window.instances[0].webContents;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const invoke = (channel: string, ...args: unknown[]) =>
    f.ipcMain.handle.mock.calls.find(([name]) => name === channel)![1](event, ...args);
  expect(await invoke("workflows:delete", saved.id)).toEqual({ ok: false, code: "busy" });
  expect(await invoke("workflows:run", saved.id)).toEqual({
    ok: true,
    value: { ok: false, reason: "alreadyRunning" },
  });
  expect(await invoke("workflows:stop", saved.id, paused.id)).toEqual({
    ok: true,
    value: { ok: true },
  });
  const [stopped] = await workflows.listRuns(saved.id);
  expect(stopped.status).toBe("stopped");
  expect(contents.send).toHaveBeenCalledWith("workflows:run-changed", {
    workflowId: saved.id,
    run: stopped,
  });
  expect(f.Notification.instances).toEqual([]);
  expect(await invoke("workflows:delete", saved.id)).toEqual({ ok: true, value: undefined });
  expect(await workflows.get(saved.id)).toBeUndefined();
});

it.each(["quit", "window"])(
  "stops sharing on %s and waits for shutdown before quitting",
  async (kind) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const share = { start: vi.fn(), stop: vi.fn(() => pending), status: vi.fn(() => null) };
    vi.spyOn(shareModule, "createSessionShareServer").mockReturnValueOnce(share);
    const f = fixture();
    await runDesktop(f.electron);
    if (kind === "quit") f.app.emit("before-quit", { preventDefault: vi.fn() });
    else f.Window.instances[0].emit("closed");
    expect(share.stop).toHaveBeenCalledOnce();
    expect(f.app.quit).not.toHaveBeenCalled();
    finish();
    if (kind === "quit") await vi.waitFor(() => expect(f.app.quit).toHaveBeenCalledOnce());
  },
);

it("starts the session temp sweep without waiting for cleanup", async () => {
  let finish!: () => void;
  vi.mocked(imageFiles.sweepSessionTempDirectories).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const f = fixture();
  await runDesktop(f.electron);
  expect(imageFiles.sweepSessionTempDirectories).toHaveBeenCalledOnce();
  expect(f.Window.instances[0].show).toHaveBeenCalledOnce();
  expect(f.dialog.showErrorBox).not.toHaveBeenCalled();
  finish();
});
it.each([false, true])(
  "waits for session image cleanup under the same five-second quit cap, timeout %s",
  async (timeout) => {
    vi.useFakeTimers();
    createScheduler.mockReturnValueOnce({
      ...schedulerControls(),
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    });
    vi.spyOn(workflowRunnerModule, "createWorkflowRunner").mockReturnValueOnce({
      continue: vi.fn(),
      stopRun: vi.fn(),
      run: vi.fn(),
      isRunning: vi.fn(() => false),
      stop: vi.fn(async () => {}),
    });
    const createRunner = vi.spyOn(sessionModule, "createSessionRunner");
    const f = fixture();
    await runDesktop(f.electron);
    const runner = createRunner.mock.results[0].value;
    const busy = vi.spyOn(runner, "busy").mockReturnValue(true);
    const stopAll = vi.spyOn(runner, "stopAll");
    f.app.emit("before-quit", { preventDefault: vi.fn() });
    expect(stopAll).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.app.quit).not.toHaveBeenCalled();
    if (!timeout) busy.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.app.quit).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);
it("quits promptly when session cleanup finishes before the cap", async () => {
  vi.useFakeTimers();
  createScheduler.mockReturnValueOnce({
    ...schedulerControls(),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  });
  const createRunner = vi.spyOn(sessionModule, "createSessionRunner");
  const f = fixture();
  await runDesktop(f.electron);
  const busy = vi.spyOn(createRunner.mock.results[0].value, "busy").mockReturnValue(true);
  f.app.emit("before-quit", { preventDefault: vi.fn() });
  await vi.advanceTimersByTimeAsync(100);
  expect(f.app.quit).not.toHaveBeenCalled();
  busy.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(25);
  expect(f.app.quit).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
