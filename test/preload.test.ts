import { WorkflowFileStore } from "../src/workflow-files.js";
import { S } from "../src/strings.js";
import { pausedWorkflowRun, workflowInput, workflowRun } from "./workflow-fixtures.js";
import { GEMINI_KEY_URL, GEMINI_INSTALL_URL } from "../src/gemini-bridge.js";
import { createGeminiKey } from "../src/gemini-key.js";
import { ProfileFileStore } from "../src/profile-files.js";
import { TemplateFileStore } from "../src/template-files.js";
import { SettingsFileStore } from "../src/settings-files.js";
import { RELEASES_URL } from "../src/settings-ipc.js";
import { EventEmitter } from "node:events";
import { SessionFileStore } from "../src/session-files.js";
import { registerSessionShareHandlers } from "../src/session-share-ipc.js";
import { registerSessionExportHandler } from "../src/session-export-ipc.js";
import { fakePdfWindow, exportSession } from "./session-export-fixtures.js";
import { MAX_REPLY_TEXT, type SessionErrorCode } from "../src/sessions/session.js";
import { validSlugId } from "../src/text-validation.js";
import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { ProjectFileStore } from "../src/project-files.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { scheduleInput } from "./schedule-fixtures.js";
import { TeamFileStore } from "../src/team-files.js";
import type { LoomBridge } from "../src/bridge.js";
import {
  agentInput,
  draft,
  fakeKeychain,
  fakeSessionRunner,
  files,
  ipcFixture,
} from "./agent-fixtures.js";
import { CLAUDE_INSTALL_URL } from "../src/claude-ipc.js";
import { claudeFixture, fakeToken, codexFixture } from "./cli-fixtures.js";

import { CODEX_INSTALL_URL } from "../src/codex-ipc.js";

async function compilePreload(root: string) {
  const output = join(root, "compiled");
  await promisify(execFile)(
    process.execPath,
    [
      fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)),
      "--project",
      fileURLToPath(new URL("../tsconfig.json", import.meta.url)),
      "--outDir",
      output,
    ],
    { timeout: 10_000 },
  );
  return output;
}

it("runs a sandbox-compatible preload through the IPC handlers and a real file store", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-preload-"));
  try {
    const keychain = fakeKeychain();
    const store = new AgentFileStore(root, keychain);
    await store.initialize();
    const projects = new ProjectFileStore(root, (id) => store.has(id));
    await projects.initialize();
    const templates = new TemplateFileStore(root);
    await templates.initialize();
    const workflows = new WorkflowFileStore(
      root,
      (id) => store.has(id),
      async (id) => !!(await projects.get(id)),
      () => false,
    );
    await workflows.initialize();
    const schedules = new ScheduleFileStore(root);
    await schedules.initialize();
    const teams = new TeamFileStore(root, (id) => store.has(id));
    await teams.initialize();
    const claude = claudeFixture();
    const codex = codexFixture();
    const sessions = new SessionFileStore(root);
    await sessions.initialize();
    const sessionRunner = { ...fakeSessionRunner(sessions), busy: vi.fn(() => false) };
    const profile = new ProfileFileStore(root);
    await profile.initialize();
    const settings = new SettingsFileStore(root);
    await settings.initialize();
    const { invoke, external, contents, dialog, ipcMain, window } = ipcFixture({
      links: true,
      gemini: createGeminiKey({ keychain }),
      profile: { profile, root },
      store,
      projects,
      templates,
      teams,
      schedules,
      workflows,
      claude: claude.cli,
      codex: codex.cli,
      sessions,
      sessionRunner,
      transfer: { agents: store, schedules, workflows, root },
      settings: {
        settings,
        root,
        version: "1.2.3",
        platform: "linux",
        claude: claude.cli,
        codex: codex.cli,
        gemini: { detected: () => "/fake/gemini" },
      },
    });
    registerSessionExportHandler(ipcMain, window.webContents, {
      sessions,
      window,
      dialog,
      BrowserWindow: fakePdfWindow().Window,
    });
    const shareStatus = {
      sessionId: "shared-session",
      title: "Shared",
      port: 8765,
      url: `http://127.0.0.1:8765/s/${"a".repeat(43)}`,
    };
    const share = {
      start: vi.fn(async () => shareStatus),
      stop: vi.fn(async () => {}),
      status: vi.fn(() => shareStatus),
    };
    registerSessionShareHandlers(ipcMain, window.webContents, {
      sessions: {
        get: vi.fn(async () => ({ ...exportSession(), id: "shared-session", title: "Shared" })),
      },
      share,
    });
    const renderer = Object.assign(new EventEmitter(), { invoke });
    contents.send.mockImplementation((channel, value) => renderer.emit(channel, {}, value));
    let bridge!: LoomBridge;
    const exposeInMainWorld = vi.fn((name, value) => {
      expect(name).toBe("loom");
      bridge = value;
    });
    const require = vi.fn((name) => {
      expect(name).toBe("electron");
      return { contextBridge: { exposeInMainWorld }, ipcRenderer: renderer };
    });
    const output = await compilePreload(root);
    const compiled = await fs.readFile(join(output, "preload.cjs"), "utf8");
    const desktop = await fs.readFile(join(output, "desktop.js"), "utf8");
    expect(desktop).toContain('new URL("./preload.cjs", import.meta.url)');
    runInNewContext(compiled, { exports: {}, require });
    expect(require).toHaveBeenCalledExactlyOnceWith("electron");
    expect(exposeInMainWorld).toHaveBeenCalledOnce();
    expect(Object.keys(bridge)).toEqual([
      "browserAccess",
      "agentTests",
      "guardrails",
      "links",
      "editor",
      "profile",
      "settings",
      "agents",
      "projects",
      "templates",
      "workflows",
      "schedules",
      "teams",
      "contextFiles",
      "claude",
      "share",
      "sessions",
      "codex",
      "gemini",
    ]);
    expect(Object.keys(bridge.share)).toEqual(["start", "stop", "status", "onChanged"]);
    expect(await bridge.share.status()).toEqual({ ok: true, value: shareStatus });
    expect(
      await bridge.share.start({
        sessionId: "shared-session",
        content: "<p>Snapshot</p>",
        port: 8765,
      }),
    ).toEqual({ ok: true, value: shareStatus });
    expect(share.start).toHaveBeenCalledWith({
      sessionId: "shared-session",
      title: "Shared",
      content: "<p>Snapshot</p>",
      port: 8765,
    });
    expect(await bridge.share.stop()).toEqual({ ok: true, value: undefined });
    const shareChanged = vi.fn();
    const offShare = bridge.share.onChanged(shareChanged);
    renderer.emit("share:changed", {}, shareStatus);
    renderer.emit("share:changed", {}, null);
    for (const invalid of [
      undefined,
      {},
      { ...shareStatus, port: 0 },
      { ...shareStatus, url: "http://foreign.test" },
      { ...shareStatus, sessionId: "../invalid" },
    ])
      renderer.emit("share:changed", {}, invalid);
    expect(shareChanged.mock.calls).toEqual([[shareStatus], [null]]);
    offShare();
    expect(renderer.listenerCount("share:changed")).toBe(0);
    expect(Object.keys(bridge.links)).toEqual(["open"]);
    expect(await bridge.links.open("https://example.com/docs")).toEqual({
      ok: true,
      value: undefined,
    });
    expect(external.openExternal).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
    expect(await bridge.links.open("file:///tmp/fixture")).toEqual({ ok: false, code: "invalid" });
    expect(external.openExternal).toHaveBeenCalledOnce();
    external.openExternal.mockClear();
    expect(Object.keys(bridge.editor)).toEqual(["list", "read", "write"]);
    const folder = join(root, "editor-fixture");
    await fs.mkdir(folder);
    await fs.writeFile(join(folder, "hello.txt"), "Hello");
    const editorProject = await projects.create({
      type: "code",
      name: "Editor fixture",
      localPath: folder,
    });
    expect(await bridge.editor.list(editorProject.id, "")).toMatchObject({
      ok: true,
      value: { kind: "directory", entries: [{ name: "hello.txt", kind: "file" }] },
    });
    const read = await bridge.editor.read(editorProject.id, "hello.txt");
    expect(read).toMatchObject({ ok: true, value: { kind: "text", content: "Hello" } });
    if (!read.ok || read.value.kind !== "text") throw new Error("Expected text");
    expect(
      await bridge.editor.write(editorProject.id, "hello.txt", "Edited", read.value.version),
    ).toMatchObject({ ok: true, value: { ok: true } });
    expect(
      await bridge.editor.write(editorProject.id, "hello.txt", "Forced", read.value.version, true),
    ).toMatchObject({ ok: true, value: { ok: true } });
    expect(await fs.readFile(join(folder, "hello.txt"), "utf8")).toBe("Forced");
    await projects.delete(editorProject.id);
    expect(Object.keys(bridge.profile)).toEqual(["get", "save", "storage", "export"]);
    expect(await bridge.profile.get()).toEqual({ ok: true, value: {} });
    expect(await bridge.profile.save({ displayName: "  Ada  ", defaultAgentId: "ada" })).toEqual({
      ok: true,
      value: { displayName: "Ada", defaultAgentId: "ada" },
    });
    expect(await bridge.profile.storage()).toMatchObject({
      ok: true,
      value: { sessions: 0, agents: 0, total: expect.any(Number) },
    });
    expect(
      await (
        bridge.profile.export as (...args: unknown[]) => ReturnType<typeof bridge.profile.export>
      )("/untrusted.zip", ["Cookies"]),
    ).toEqual({ ok: true, value: { canceled: true } });
    expect(dialog.showSaveDialog).toHaveBeenCalledOnce();
    expect(Object.keys(bridge.templates)).toEqual(["list", "save", "delete"]);
    expect(await bridge.templates.list()).toEqual({ ok: true, value: [] });
    const template = await bridge.templates.save({
      name: "Research brief",
      text: "  Research this.\n",
    });
    if (!template.ok) throw new Error("Save failed");
    expect(await bridge.templates.list()).toEqual({ ok: true, value: [template.value] });
    const edited = await bridge.templates.save(
      { name: "Renamed", text: "Updated" },
      template.value.id,
    );
    expect(edited).toMatchObject({
      ok: true,
      value: { id: "renamed.md", name: "Renamed", text: "Updated" },
    });
    expect(await bridge.templates.save({ name: "", text: "Blank name" })).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(await bridge.templates.delete("../bad")).toEqual({ ok: false, code: "invalid" });
    expect(await bridge.templates.delete("renamed.md")).toEqual({ ok: true, value: undefined });
    expect(await bridge.templates.list()).toEqual({ ok: true, value: [] });
    expect(Object.keys(bridge.settings)).toEqual([
      "get",
      "setGuardrails",
      "setTheme",
      "chooseCliPath",
      "resetCliPath",
      "info",
      "openDataFolder",
      "openReleases",
    ]);
    expect(await bridge.settings.get()).toEqual({ ok: true, value: {} });
    expect(await bridge.settings.setTheme("dark")).toMatchObject({
      ok: true,
      value: { theme: "dark" },
    });
    const executable = join(root, "fixture-cli");
    await fs.writeFile(executable, "fake", { mode: 0o700 });
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [executable] });
    expect(await bridge.settings.chooseCliPath("claude")).toMatchObject({
      ok: true,
      value: { claudePath: executable },
    });
    expect(await bridge.settings.resetCliPath("claude")).toMatchObject({
      ok: true,
      value: { claudePath: undefined },
    });
    expect(await bridge.settings.info()).toMatchObject({
      ok: true,
      value: { version: "1.2.3", dataFolder: root, platform: "linux" },
    });
    await bridge.settings.openDataFolder();
    expect(external.openPath).toHaveBeenCalledExactlyOnceWith(root);
    await bridge.settings.openReleases();
    expect(external.openExternal).toHaveBeenCalledExactlyOnceWith(RELEASES_URL);
    external.openExternal.mockClear();
    expect(Object.keys(bridge.sessions)).toEqual([
      "clear",
      "list",
      "search",
      "get",
      "trace",
      "export",
      "setTags",
      "attachment",
      "updateMemory",
      "send",
      "stop",
      "test",
      "stopTest",
      "onEvent",
    ]);
    expect(await bridge.sessions.test(draft(), "Hi")).toEqual({
      ok: true,
      value: { text: "Test reply", prompt: "Instructions" },
    });
    expect(await bridge.sessions.stopTest()).toEqual({ ok: true, value: undefined });
    expect(await bridge.sessions.attachment("../bad", "../bad")).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(await bridge.sessions.list()).toEqual({ ok: true, value: [] });
    const onEvent = vi.fn();
    const unsubscribe = bridge.sessions.onEvent(onEvent);
    const sent = await bridge.sessions.send(null, { agentId: "ada", text: "Hello" });
    if (!sent.ok || !("sessionId" in sent.value)) throw new Error("Send failed");
    const sessionId = sent.value.sessionId;
    expect(await bridge.sessions.export({ format: "md", sessionId, content: "# Hello" })).toEqual({
      ok: true,
      value: { canceled: true },
    });
    expect(await bridge.sessions.setTags(sessionId, [" Draft ", "draft"])).toMatchObject({
      ok: true,
      value: { id: sessionId, tags: ["Draft"] },
    });
    expect(await bridge.sessions.setTags(sessionId, ["bad,tag"])).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(await bridge.sessions.setTags(sessionId, [])).toMatchObject({
      ok: true,
      value: { id: sessionId },
    });
    expect(await bridge.sessions.updateMemory(sessionId)).toEqual({
      ok: true,
      value: { outcome: "nothing" },
    });
    expect(sessionRunner.updateMemory).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(await bridge.sessions.updateMemory("../bad")).toEqual({ ok: false, code: "invalid" });
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ sessionId, type: "started" });
    expect(await bridge.sessions.get(sessionId)).toMatchObject({
      ok: true,
      value: { id: sessionId, messages: [{ role: "user", text: "Hello" }] },
    });
    expect(await bridge.sessions.list()).toMatchObject({
      ok: true,
      value: [{ id: sessionId, preview: "Hello" }],
    });
    expect(await bridge.sessions.search("hello")).toMatchObject({
      ok: true,
      value: { results: [{ id: sessionId, snippet: { match: "Hello" } }], more: false },
    });
    expect(await bridge.sessions.search("x")).toEqual({ ok: false, code: "invalid" });
    expect(await bridge.sessions.clear()).toEqual({ ok: true, value: undefined });
    expect(await bridge.sessions.list()).toEqual({ ok: true, value: [] });
    const message = {
      id: "reply",
      role: "agent",
      text: "Answer",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    for (const event of [
      { sessionId, type: "delta", text: "Answer" },
      { sessionId, type: "done", message },
      { sessionId, type: "error", code: "failed" },
    ]) {
      renderer.emit("sessions:event", {}, event);
      expect(onEvent).toHaveBeenLastCalledWith(event);
    }
    const validCalls = onEvent.mock.calls.length;
    for (const event of [
      null,
      {},
      { sessionId: "../escape", type: "started" },
      { sessionId, type: "unknown" },
      { sessionId, type: "delta", text: 1 },
      { sessionId, type: "delta", text: "Bad", replace: false },
      { sessionId, type: "delta", text: "x".repeat(200_001) },
      { sessionId, type: "error", code: "private output" },
      { sessionId, type: "done", message: null },
      ...[
        { role: "user" },
        { text: "" },
        { text: "x".repeat(200_001) },
        { createdAt: "bad" },
        { failed: false },
        { id: "../bad" },
      ].map((invalid) => ({ sessionId, type: "done", message: { ...message, ...invalid } })),
    ]) {
      renderer.emit("sessions:event", {}, event);
    }
    expect(onEvent).toHaveBeenCalledTimes(validCalls);
    unsubscribe();
    renderer.emit("sessions:event", {}, { sessionId, type: "started" });
    expect(onEvent).toHaveBeenCalledTimes(validCalls);
    expect(renderer.listenerCount("sessions:event")).toBe(0);
    expect(Object.keys(bridge.claude)).toEqual([
      "folderLock",
      "status",
      "login",
      "cancelLogin",
      "saveToken",
      "removeToken",
      "openInstallGuide",
    ]);
    expect(await bridge.claude.status()).toEqual({
      ok: true,
      value: { installed: true, signedIn: false, tokenSaved: false },
    });
    expect(await bridge.claude.saveToken(fakeToken)).toEqual({ ok: true, value: undefined });
    expect(await bridge.claude.status()).toEqual({
      ok: true,
      value: { installed: true, signedIn: false, tokenSaved: true },
    });
    expect(await bridge.claude.removeToken()).toEqual({ ok: true, value: undefined });
    const login = bridge.claude.login();
    expect(await bridge.claude.cancelLogin()).toEqual({ ok: true, value: undefined });
    claude.child.emit("close", null);
    expect(await login).toEqual({ ok: false, code: "storage" });
    expect(await bridge.claude.openInstallGuide()).toEqual({ ok: true, value: undefined });
    expect(external.openExternal).toHaveBeenCalledExactlyOnceWith(CLAUDE_INSTALL_URL);
    expect(Object.keys(bridge.gemini)).toEqual([
      "status",
      "save",
      "remove",
      "openKeyPage",
      "openInstallGuide",
    ]);
    expect(await bridge.gemini.status()).toEqual({
      ok: true,
      value: { keychainAvailable: true, connected: false },
    });
    expect(await bridge.gemini.save("test-key-123")).toEqual({ ok: true, value: undefined });
    expect(keychain.set).toHaveBeenCalledWith("gemini:api-key", "test-key-123");
    expect(await bridge.gemini.status()).toEqual({
      ok: true,
      value: { keychainAvailable: true, connected: true },
    });
    expect(await bridge.gemini.remove()).toEqual({ ok: true, value: undefined });
    expect(await bridge.gemini.status()).toEqual({
      ok: true,
      value: { keychainAvailable: true, connected: false },
    });
    expect(await bridge.gemini.openInstallGuide()).toEqual({ ok: true, value: undefined });
    expect(external.openExternal).toHaveBeenLastCalledWith(GEMINI_INSTALL_URL);
    expect(await bridge.gemini.openKeyPage()).toEqual({ ok: true, value: undefined });
    expect(external.openExternal).toHaveBeenLastCalledWith(GEMINI_KEY_URL);
    expect(Object.keys(bridge.codex)).toEqual([
      "models",
      "status",
      "login",
      "cancelLogin",
      "logout",
      "openInstallGuide",
    ]);
    expect(await bridge.codex.status()).toEqual({
      ok: true,
      value: { installed: true, signedIn: false },
    });
    const codexLogin = bridge.codex.login();
    expect(await bridge.codex.cancelLogin()).toEqual({ ok: true, value: undefined });
    codex.child.emit("close", null);
    expect(await codexLogin).toEqual({ ok: false, code: "storage" });
    codex.execute.mockImplementation((_command, _args, _options, callback) => {
      callback(null, "", "");
      return { stdin: null };
    });
    expect(await bridge.codex.logout()).toEqual({ ok: true, value: undefined });
    expect(await bridge.codex.openInstallGuide()).toEqual({ ok: true, value: undefined });
    expect(external.openExternal).toHaveBeenLastCalledWith(CODEX_INSTALL_URL);
    expect(Object.keys(bridge.projects)).toEqual([
      "list",
      "create",
      "update",
      "setAgents",
      "delete",
      "addContextFiles",
      "removeContextFile",
    ]);
    expect(await bridge.projects.list()).toEqual({ ok: true, value: [] });
    const project = await bridge.projects.create({ type: "code", name: "Example" });
    expect(project.ok).toBe(true);
    if (!project.ok) throw new Error("Create failed");
    expect(project.value.id).toBe("example");
    expect(await bridge.projects.list()).toEqual({ ok: true, value: [project.value] });
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [executable] });
    expect(await bridge.projects.addContextFiles(project.value.id)).toMatchObject({
      ok: true,
      value: { contextFiles: [executable] },
    });
    expect(await bridge.contextFiles.status("project", project.value.id)).toEqual({
      ok: true,
      value: [
        {
          path: executable,
          state: "ok",
          size: 4,
          modifiedAt: (await fs.stat(executable)).mtime.toISOString(),
        },
      ],
    });
    expect(await bridge.projects.removeContextFile(project.value.id, executable)).toMatchObject({
      ok: true,
      value: { contextFiles: [] },
    });
    const updatedProject = await bridge.projects.update(project.value.id, {
      type: "code",
      name: "Renamed",
    });
    expect(updatedProject).toMatchObject({
      ok: true,
      value: {
        id: "example",
        name: "Renamed",
        createdAt: project.value.createdAt,
        updatedAt: expect.any(String),
      },
    });
    expect(await bridge.projects.list()).toEqual({
      ok: true,
      value: [updatedProject.ok && updatedProject.value],
    });
    expect(await bridge.projects.delete(project.value.id)).toEqual({ ok: true, value: undefined });
    expect(await bridge.projects.list()).toEqual({ ok: true, value: [] });
    expect(await fs.readdir(join(root, "projects"))).toEqual([]);
    expect(Object.keys(bridge.agents)).toEqual([
      "versions",
      "version",
      "restore",
      "export",
      "pickImport",
      "previewImport",
      "import",
      "list",
      "save",
      "delete",
      "readMemory",
      "saveMemory",
      "addContextFiles",
      "removeContextFile",
      "chooseKnowledgeBase",
      "removeKnowledgeBase",
      "knowledgeBaseFiles",
      "knowledgeBaseStatus",
      "checkKnowledgeBase",
      "reindexKnowledgeBase",
      "onKnowledgeBaseChanged",
    ]);
    expect(await bridge.agents.export(null)).toMatchObject({ ok: true, value: { canceled: true } });
    expect(await bridge.agents.pickImport()).toEqual({ ok: true, value: { canceled: true } });
    expect(await bridge.agents.previewImport("{")).toMatchObject({
      ok: true,
      value: { ok: false, errors: [S.transfer.invalidJson] },
    });
    expect(await bridge.agents.import("{", {})).toMatchObject({
      ok: true,
      value: { agents: 0, errors: [S.transfer.invalidJson] },
    });
    expect(await bridge.agents.list()).toEqual({ ok: true, value: [] });
    const saved = await bridge.agents.save(draft(), "secret-test-key");
    expect(await bridge.agents.readMemory("ada")).toEqual({
      ok: true,
      value: { text: "", overLimit: false },
    });
    expect(await bridge.agents.saveMemory("ada", " Notes\n")).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await bridge.agents.readMemory("ada")).toEqual({
      ok: true,
      value: { text: " Notes\n", overLimit: false },
    });
    expect(await bridge.agents.saveMemory("ada", "")).toEqual({ ok: true, value: undefined });
    expect(await bridge.agents.readMemory("../bad")).toEqual({ ok: false, code: "invalid" });
    expect(await bridge.agents.saveMemory("missing", "text")).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error("Save failed");
    const history = await bridge.agents.versions(saved.value.id);
    expect(history).toMatchObject({
      ok: true,
      value: { skipped: 0, versions: [{ reason: "save" }] },
    });
    if (!history.ok) throw new Error("History failed");
    const firstVersion = history.value.versions[0].file;
    expect(await bridge.agents.version(saved.value.id, firstVersion)).toMatchObject({
      ok: true,
      value: { changes: [] },
    });
    expect(await bridge.agents.restore(saved.value.id, firstVersion)).toMatchObject({
      ok: true,
      value: { id: saved.value.id, hasApiKey: true },
    });
    expect(saved.value.id).toBe("ada");
    expect(saved.value.hasApiKey).toBe(true);
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [executable] });
    expect(await bridge.agents.addContextFiles(saved.value.id)).toMatchObject({
      ok: true,
      value: { contextFiles: [executable] },
    });
    expect(await bridge.agents.removeContextFile(saved.value.id, executable)).toMatchObject({
      ok: true,
      value: { contextFiles: [] },
    });
    expect(await bridge.agents.chooseKnowledgeBase(saved.value.id)).toMatchObject({
      ok: true,
      value: { id: saved.value.id },
    });
    const knowledgeFolder = join(root, "knowledge");
    await fs.mkdir(knowledgeFolder);
    await fs.writeFile(join(knowledgeFolder, "notes.txt"), "notes");
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [knowledgeFolder] });
    expect(await bridge.agents.chooseKnowledgeBase(saved.value.id)).toMatchObject({
      ok: true,
      value: { knowledgeBase: { folder: knowledgeFolder } },
    });
    expect(await bridge.agents.knowledgeBaseFiles(saved.value.id)).toEqual({
      ok: true,
      value: {
        status: "ok",
        files: [{ path: "notes.txt", size: 5, mtimeMs: expect.any(Number), type: "txt" }],
        skipped: 0,
        truncated: false,
      },
    });
    expect(await bridge.agents.removeKnowledgeBase(saved.value.id)).toMatchObject({
      ok: true,
      value: { id: saved.value.id },
    });
    expect(await bridge.agents.knowledgeBaseFiles(saved.value.id)).toEqual({
      ok: true,
      value: { status: "missing" },
    });
    for (const action of [
      "knowledgeBaseStatus",
      "checkKnowledgeBase",
      "reindexKnowledgeBase",
    ] as const) {
      expect(await bridge.agents[action](saved.value.id)).toEqual({
        ok: true,
        value: { state: "none" },
      });
    }
    const knowledgeChanged = vi.fn(),
      offKnowledge = bridge.agents.onKnowledgeBaseChanged(knowledgeChanged);
    const finished = {
      agentId: "ada",
      state: "chunked",
      files: 4,
      chunks: 10,
      updatedAt: "2026-12-21T00:00:00.000Z",
      truncated: false,
      noText: 1,
      tooLarge: 1,
      error: 1,
    };
    for (const value of [
      null,
      {},
      { agentId: "../bad", state: "none" },
      { agentId: "ada", state: "invented" },
      { agentId: "ada", state: "indexing", phase: "reading", done: -1, total: 1 },
      { agentId: "ada", state: "indexing", phase: "reading", done: 2, total: 1 },
      { agentId: "ada", state: "indexing", done: 0, total: 1 },
      { agentId: "ada", state: "indexing", phase: "unknown", done: 0, total: 1 },
      { agentId: "ada", state: "indexing", phase: "model", downloading: "yes", done: 0, total: 1 },
      { agentId: "ada", state: "indexing", phase: "reading", downloading: true, done: 0, total: 1 },
      { agentId: "ada", state: "indexing", phase: "reading", done: 0, total: 501 },
      { agentId: "ada", state: "indexing", phase: "embedding", done: 0, total: 20_001 },
      { ...finished, embedError: false },
      { ...finished, embedError: true },
      { ...finished, embedError: "unknown" },
      { ...finished, state: "indexed", embedError: true },
      { ...finished, chunks: 20_001 },
      { ...finished, noText: 5 },
      { ...finished, updatedAt: "invalid" },
    ]) {
      renderer.emit("agents:knowledgeBaseChanged", {}, value);
    }
    expect(knowledgeChanged).not.toHaveBeenCalled();
    const events = [
      { agentId: "ada", state: "none" },
      { agentId: "ada", state: "notIndexed" },
      { agentId: "ada", state: "indexing", phase: "reading", done: 1, total: 4 },
      {
        agentId: "ada",
        state: "indexing",
        phase: "model",
        downloading: true,
        done: 0,
        total: 20_000,
      },
      { agentId: "ada", state: "indexing", phase: "embedding", done: 32, total: 20_000 },
      finished,
      { ...finished, state: "indexed" },
      { ...finished, embedError: "download" },
      { ...finished, embedError: "unavailable" },
      { ...finished, embedError: "save" },
      { agentId: "ada", state: "failed" },
    ];
    for (const event of events) renderer.emit("agents:knowledgeBaseChanged", {}, event);
    expect(knowledgeChanged.mock.calls).toEqual(events.map((event) => [event]));
    offKnowledge();
    renderer.emit("agents:knowledgeBaseChanged", {}, finished);
    expect(knowledgeChanged).toHaveBeenCalledTimes(events.length);
    const assignedProject = await bridge.projects.create({ type: "other", name: "Assigned" });
    if (!assignedProject.ok) throw new Error("Create failed");
    const assigned = await bridge.projects.setAgents(assignedProject.value.id, ["ada"]);
    expect(assigned).toMatchObject({ ok: true, value: { id: "assigned", agents: ["ada"] } });
    expect(await bridge.projects.list()).toEqual({
      ok: true,
      value: [assigned.ok && assigned.value],
    });
    expect(await bridge.projects.setAgents(assignedProject.value.id, ["missing"])).toEqual({
      ok: false,
      code: "invalid",
    });
    await bridge.projects.delete(assignedProject.value.id);
    expect(Object.keys(bridge.schedules)).toEqual([
      "chooseFolder",
      "notificationsSupported",
      "keychainAvailable",
      "onOpen",
      "list",
      "create",
      "update",
      "setEnabled",
      "delete",
      "listRuns",
      "runNow",
      "skipNext",
      "status",
      "onStatusChanged",
      "onRunsChanged",
    ]);
    expect(await bridge.schedules.chooseFolder()).toEqual({ ok: true, value: undefined });
    expect(await bridge.schedules.notificationsSupported()).toEqual({ ok: true, value: false });
    expect(await bridge.schedules.keychainAvailable()).toEqual({ ok: true, value: false });
    const opened = vi.fn();
    const offOpen = bridge.schedules.onOpen(opened);
    for (const id of [null, 1, "../private", "", {}, "review"])
      renderer.emit("schedules:open", {}, id);
    expect(opened.mock.calls).toEqual([[null], ["review"]]);
    offOpen();
    renderer.emit("schedules:open", {}, "review");
    expect(opened).toHaveBeenCalledTimes(2);
    const changed = vi.fn();
    const statusChanged = vi.fn();
    const offStatus = bridge.schedules.onStatusChanged(statusChanged);
    for (const id of [null, 1, "../private", "", "review"])
      renderer.emit("schedules:statusChanged", {}, id);
    expect(statusChanged).toHaveBeenCalledExactlyOnceWith("review");
    offStatus();
    renderer.emit("schedules:statusChanged", {}, "review");
    expect(statusChanged).toHaveBeenCalledOnce();
    expect(await bridge.schedules.runNow("review")).toEqual({
      ok: true,
      value: { ok: false, reason: "notRunning" },
    });
    expect(await bridge.schedules.skipNext("review", "2026-12-19T15:00:00.000Z")).toEqual({
      ok: true,
      value: { ok: false, reason: "noUpcomingSlot" },
    });
    expect(await bridge.schedules.status("review")).toEqual({
      ok: true,
      value: { running: false },
    });
    const offRuns = bridge.schedules.onRunsChanged(changed);
    for (const id of ["review", "a".repeat(64) + "-2", "../bad", "A", "", null, {}]) {
      renderer.emit("schedules:runsChanged", {}, id);
    }
    expect(changed.mock.calls).toEqual([["review"], ["a".repeat(64) + "-2"]]);
    offRuns();
    renderer.emit("schedules:runsChanged", {}, "review");
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await bridge.schedules.list()).toEqual({ ok: true, value: [] });
    const schedule = await bridge.schedules.create(scheduleInput());
    if (!schedule.ok) throw new Error("Create failed");
    expect(await bridge.schedules.list()).toEqual({ ok: true, value: [schedule.value] });
    expect(
      await bridge.schedules.update(schedule.value.id, scheduleInput({ name: "Changed" })),
    ).toMatchObject({ ok: true, value: { name: "Changed", id: schedule.value.id } });
    expect(await bridge.schedules.setEnabled(schedule.value.id, false)).toMatchObject({
      ok: true,
      value: { enabled: false },
    });
    expect(await bridge.schedules.listRuns(schedule.value.id)).toEqual({ ok: true, value: [] });
    expect(await bridge.schedules.delete(schedule.value.id)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await bridge.schedules.list()).toEqual({ ok: true, value: [] });
    expect(Object.keys(bridge.workflows)).toEqual([
      "list",
      "create",
      "update",
      "delete",
      "run",
      "continueRun",
      "stopRun",
      "listRuns",
      "onRunChanged",
    ]);
    expect(await bridge.workflows.list()).toEqual({ ok: true, value: [] });
    const workflow = await bridge.workflows.create(workflowInput());
    if (!workflow.ok) throw new Error("Create failed");
    expect(await bridge.workflows.list()).toEqual({ ok: true, value: [workflow.value] });
    expect(
      await bridge.workflows.update(workflow.value.id, workflowInput({ name: "Changed" })),
    ).toMatchObject({ ok: true, value: { id: workflow.value.id, name: "Changed" } });
    expect(await bridge.workflows.run(workflow.value.id)).toEqual({
      ok: true,
      value: { ok: false, reason: "notRunning" },
    });
    for (const method of ["continueRun", "stopRun"] as const) {
      expect(await bridge.workflows[method](workflow.value.id, "run-one")).toEqual({
        ok: true,
        value: { ok: false, reason: "notRunning" },
      });
      expect(await bridge.workflows[method]("../bad", "run-one")).toEqual({
        ok: false,
        code: "invalid",
      });
      expect(await bridge.workflows[method](workflow.value.id, "../bad")).toEqual({
        ok: false,
        code: "invalid",
      });
    }
    const workflowHistory = workflowRun();
    await workflows.writeRun(workflow.value.id, workflowHistory, workflow.value.createdAt);
    expect(await bridge.workflows.listRuns(workflow.value.id)).toEqual({
      ok: true,
      value: [workflowHistory],
    });
    const workflowChanged = vi.fn();
    const unsubscribeWorkflow = bridge.workflows.onRunChanged(workflowChanged);
    const change = { workflowId: workflow.value.id, run: workflowHistory };
    contents.send("workflows:run-changed", change);
    expect(workflowChanged).toHaveBeenCalledExactlyOnceWith(change);
    for (const invalid of [
      null,
      {},
      { ...change, workflowId: "../bad" },
      { ...change, run: null },
      { ...change, run: { id: "run" } },
    ]) {
      contents.send("workflows:run-changed", invalid);
    }
    expect(workflowChanged).toHaveBeenCalledOnce();
    const paused = pausedWorkflowRun();
    const stopped = {
      ...paused,
      status: "stopped" as const,
      finishedAt: paused.startedAt,
      steps: paused.steps.map((step) =>
        step.status === "pending" ? { ...step, status: "cancelled" as const } : step,
      ),
    };
    for (const run of [paused, stopped]) {
      const reviewChange = { workflowId: workflow.value.id, run };
      contents.send("workflows:run-changed", reviewChange);
      expect(workflowChanged).toHaveBeenLastCalledWith(reviewChange);
    }
    expect(workflowChanged).toHaveBeenCalledTimes(3);
    unsubscribeWorkflow();
    contents.send("workflows:run-changed", change);
    expect(workflowChanged).toHaveBeenCalledTimes(3);
    expect(renderer.listenerCount("workflows:run-changed")).toBe(0);
    expect(await bridge.workflows.delete(workflow.value.id)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await bridge.workflows.list()).toEqual({ ok: true, value: [] });
    expect(Object.keys(bridge.teams)).toEqual(["start", "list", "create", "update", "delete"]);
    expect(await bridge.teams.list()).toEqual({ ok: true, value: [] });
    const team = await bridge.teams.create({
      name: "Builders",
      type: "code",
      members: [{ agentSlug: "ada", roleLabel: "Lead Dev" }],
    });
    expect(team.ok).toBe(true);
    if (!team.ok) throw new Error("Create failed");
    expect(team.value.id).toBe("builders");
    expect(await bridge.teams.list()).toEqual({ ok: true, value: [team.value] });
    const updatedTeam = await bridge.teams.update(team.value.id, {
      name: "Renamed team",
      type: "research",
      members: team.value.members,
    });
    expect(updatedTeam).toMatchObject({
      ok: true,
      value: {
        id: "builders",
        name: "Renamed team",
        type: "research",
        createdAt: team.value.createdAt,
        updatedAt: expect.any(String),
      },
    });
    if (!updatedTeam.ok) throw new Error("Update failed");
    expect(await bridge.teams.list()).toEqual({ ok: true, value: [updatedTeam.value] });
    expect(await bridge.teams.delete(team.value.id)).toEqual({ ok: true, value: undefined });
    expect(await bridge.teams.list()).toEqual({ ok: true, value: [] });
    expect(await fs.readdir(join(root, "teams"))).toEqual([]);
    expect(await store.has("ada")).toBe(true);
    expect(keychain.set).toHaveBeenCalledWith("ada", "secret-test-key");
    const date = new Date("2025-01-01T00:00:00.000Z");
    for (const file of files) await fs.utimes(join(root, "agents", "ada", file), date, date);
    expect(await bridge.agents.list()).toEqual({
      ok: true,
      value: [{ ...saved.value, updatedAt: "2025-01-01T00:00:00.000Z" }],
    });
    const renamed = {
      ...agentInput(saved.value),
      identity: { ...saved.value.identity, name: "Renamed" },
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-11T12:00:00.000Z"));
    const updated = await bridge.agents.save(renamed);
    expect(updated).toEqual({
      ok: true,
      value: {
        ...renamed,
        contextFiles: saved.value.contextFiles,
        folder: saved.value.folder,
        updatedAt: "2026-12-11T12:00:00.000Z",
      },
    });
    await fs.utimes(join(root, "agents", "ada", "identity.json"), date, date);
    expect(await bridge.agents.save(renamed)).toEqual({
      ok: true,
      value: {
        ...renamed,
        contextFiles: saved.value.contextFiles,
        folder: saved.value.folder,
        updatedAt: "2025-01-01T00:00:00.000Z",
      },
    });
    expect(await fs.readdir(join(root, "agents"))).toEqual(["ada"]);
    expect(await bridge.agents.delete("ada")).toEqual({ ok: true, value: undefined });
    expect(await fs.readdir(join(root, "agents"))).toEqual([]);
    expect(keychain.delete).toHaveBeenCalledWith("ada");
  } finally {
    vi.useRealTimers();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("keeps the sandbox preload error codes, stored IDs and reply caps in sync", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-preload-validation-"));
  try {
    const output = await compilePreload(root);
    const compiled = await fs.readFile(join(output, "preload.cjs"), "utf8");
    const { validSessionEvent, sessionErrorCodes } = runInNewContext(
      compiled + "\n({ validSessionEvent, sessionErrorCodes });",
      {
        exports: {},
        require: () => ({ contextBridge: { exposeInMainWorld() {} }, ipcRenderer: {} }),
      },
    ) as { validSessionEvent: (event: unknown) => boolean; sessionErrorCodes: string[] };
    const codes = {
      unsupported: true,
      notInstalled: true,
      notConnected: true,
      failed: true,
      timeout: true,
      busy: true,
      continuationTooLarge: true,
      importedReviewRequired: true,
      projectFolderUnavailable: true,
    } satisfies Record<SessionErrorCode, true>;
    expect(sessionErrorCodes).toEqual(Object.keys(codes));
    for (const code of Object.keys(codes))
      expect(validSessionEvent({ sessionId: "session", type: "error", code })).toBe(true);
    const sessions = new SessionFileStore(root);
    await sessions.initialize();
    const saved = await sessions.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      text: "Hello",
    });
    const reply = { id: "reply", role: "agent", text: "Reply", createdAt: saved.createdAt };
    const ids: unknown[] = [
      saved.id,
      saved.messages[0].id,
      "a",
      "a-2",
      "a-1",
      "a".repeat(64),
      "a".repeat(65),
      "a".repeat(64) + "-2",
      "a".repeat(64) + "-10",
      "a".repeat(64) + "-1",
      "a".repeat(64) + "-02",
      "a--b",
      "-a",
      "a-",
      "A",
      "a_b",
      "a\nb",
      "../bad",
      "",
      null,
      1,
    ];
    for (const id of ids) {
      expect(validSessionEvent({ sessionId: id, type: "started" })).toBe(validSlugId(id));
      expect(
        validSessionEvent({ sessionId: saved.id, type: "done", message: { ...reply, id } }),
      ).toBe(validSlugId(id));
    }
    const hint = {
      id: "notice",
      role: "notice",
      text: "Model changed",
      createdAt: saved.createdAt,
    };
    expect(validSessionEvent({ sessionId: saved.id, type: "message", message: hint })).toBe(true);
    expect(
      validSessionEvent({
        sessionId: saved.id,
        type: "message",
        message: { ...hint, text: "x".repeat(1001) },
      }),
    ).toBe(false);
    expect(
      validSessionEvent({
        sessionId: saved.id,
        type: "message",
        message: { ...hint, role: "agent" },
      }),
    ).toBe(true);
    expect(validSessionEvent({ sessionId: saved.id, type: "done", message: hint })).toBe(true);
    for (const length of [MAX_REPLY_TEXT, MAX_REPLY_TEXT + 1]) {
      const text = "x".repeat(length);
      expect(validSessionEvent({ sessionId: saved.id, type: "delta", text, replace: true })).toBe(
        length <= MAX_REPLY_TEXT,
      );
      expect(
        validSessionEvent({ sessionId: saved.id, type: "done", message: { ...reply, text } }),
      ).toBe(length <= MAX_REPLY_TEXT);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
