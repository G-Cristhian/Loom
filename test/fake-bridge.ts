import { HeldStore } from "../src/guardrails/held-store.js";
import { registerGuardrailHandlers } from "../src/guardrails/guardrails-ipc.js";
import type { WebContents } from "electron";
import type { KnowledgeBaseEvent, KnowledgeBaseStatus } from "../src/agents/knowledge-index.js";
import { WorkflowFileStore } from "../src/workflow-files.js";
import type { AgentMemory, MemoryUpdateResult } from "../src/agents/agent-memory.js";
import type { KnowledgeBaseListing } from "../src/agents/knowledge-base.js";
import type { WorkflowBridge } from "../src/workflows/bridge.js";
import type {
  SavedWorkflow,
  WorkflowControlResult,
  WorkflowInput,
  WorkflowRun,
  WorkflowRunChanged,
  WorkflowRunResult,
} from "../src/workflows/workflow.js";
import type { StorageResult } from "../src/storage-result.js";
import type { GeminiBridge, GeminiStatus } from "../src/gemini-bridge.js";
import { ProfileFileStore } from "../src/profile-files.js";
import type { Profile, SavedProfile, StorageUsage, ExportResult } from "../src/profile/profile.js";
import type { ProfileBridge } from "../src/profile/bridge.js";
import { TemplateFileStore } from "../src/template-files.js";
import type { TemplateBridge } from "../src/templates/bridge.js";
import type { SavedTemplate, TemplateInput } from "../src/templates/template.js";
import { SettingsFileStore } from "../src/settings-files.js";
import type { SettingsBridge } from "../src/settings/bridge.js";
import type { ContextFileScope, ContextFileStatus } from "../src/context-files.js";
import type { SavedSettings, SettingsInfo, Theme, CliBackend } from "../src/settings/settings.js";
import { loadTheme } from "../ui/src/lib/theme";
import { SessionFileStore } from "../src/session-files.js";
import { createSessionRunner } from "../src/session-runner.js";
import type {
  Session,
  SessionSummary,
  SessionEvent,
  SessionInput,
  SessionSendResult,
  SessionTestResult,
} from "../src/sessions/session.js";
import type { SessionShareStatus } from "../src/sessions/session-share.js";
import type { SessionBridge, SessionShareBridge } from "../src/sessions/bridge.js";
import type { SessionSearchResponse } from "../src/sessions/session-search.js";
import { sessionSpawnFixture } from "./cli-fixtures.js";
import { createElement } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { BACKENDS, type BackendId } from "../src/agents/agent-data.js";
import {
  agentDraft,
  type Agent,
  type AgentDraft,
  type AgentInput,
  type SavedAgent,
} from "../src/agents/agent.js";
import type { VersionDetail, VersionList } from "../src/agents/agent-versions.js";
import type { AgentBridge } from "../src/agents/bridge.js";
import type {
  AgentExportResult,
  AgentImportResult,
  ImportChoices,
  ImportPreview,
  PickImportResult,
} from "../src/agents/transfer-types.js";
import { ProjectFileStore } from "../src/project-files.js";
import type { ProjectInput, SavedProject } from "../src/projects/project.js";
import type { ProjectBridge } from "../src/projects/bridge.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import type { ScheduleBridge } from "../src/schedules/bridge.js";
import type {
  RunNowResult,
  ScheduleView,
  ScheduleSaveInput,
  ScheduleRun,
  ScheduleStatus,
  SkipNextResult,
} from "../src/schedules/schedule.js";
import { TeamFileStore } from "../src/team-files.js";
import type { TeamInput, SavedTeam } from "../src/teams/team.js";
import type { TeamBridge } from "../src/teams/bridge.js";
import { fakeKeychain, ipcFixture } from "./agent-fixtures.js";
import { claudeFixture, codexFixture, geminiFixture } from "./cli-fixtures.js";
import type { ClaudeBridge, ClaudeStatus } from "../src/claude-bridge.js";

import type { CodexBridge, CodexStatus } from "../src/codex-bridge.js";
import type {
  EditorBridge,
  EditorListing,
  EditorRead,
  EditorWrite,
} from "../src/projects/editor.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

export async function installFakeBridge(
  initial: Agent[] = [],
  initialProjects: ProjectInput[] = [],
  initialTeams: TeamInput[] = [],
) {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-renderer-"));
  roots.push(root);
  const keychain = fakeKeychain();
  const store = new AgentFileStore(root, keychain, join(root, "home"));
  await store.initialize();
  for (const agent of initial)
    await store.save(agentDraft(agent), agent.hasApiKey ? "saved-test-key" : undefined);
  const projectStore = new ProjectFileStore(root, (id) => store.has(id));
  await projectStore.initialize();
  for (const project of initialProjects) await projectStore.create(project);
  const templateStore = new TemplateFileStore(root);
  await templateStore.initialize();
  const workflowStore = new WorkflowFileStore(
    root,
    (id) => store.has(id),
    async (id) => !!(await projectStore.get(id)),
    () => false,
  );
  await workflowStore.initialize();
  const scheduleStore = new ScheduleFileStore(root, { projects: projectStore, keychain });
  await scheduleStore.initialize();
  const teamStore = new TeamFileStore(root, (id) => store.has(id));
  await teamStore.initialize();
  for (const team of initialTeams) await teamStore.create(team);
  const profileStore = new ProfileFileStore(root);
  await profileStore.initialize();
  const settingsStore = new SettingsFileStore(root);
  await settingsStore.initialize();
  const claudeFake = claudeFixture(() =>
    settingsStore.loadFailed ? null : settingsStore.current.claudePath,
  );
  const codexFake = codexFixture(() =>
    settingsStore.loadFailed ? null : settingsStore.current.codexPath,
  );
  for (const { child } of [claudeFake, codexFake]) {
    vi.mocked(child.kill).mockImplementation(() => {
      queueMicrotask(() => child.emit("close", null));
      return true;
    });
  }
  const geminiFake = geminiFixture(
    () => (settingsStore.loadFailed ? null : settingsStore.current.geminiPath),
    keychain,
  );
  const sessionStore = new SessionFileStore(root);
  await sessionStore.initialize();
  const heldListeners = new Set<() => void>();
  const held = new HeldStore(root, sessionStore, () =>
    heldListeners.forEach((callback) => callback()),
  );
  await held.initialize();
  const sessionSpawn = sessionSpawnFixture();
  const sessionRunner = createSessionRunner({
    agents: store,
    projects: projectStore,
    sessions: sessionStore,
    claudeCli: claudeFake.cli,
    codexCli: codexFake.cli,
    geminiCli: geminiFake.cli,
    workspace: await sessionStore.ensureWorkspace(),
    settings: settingsStore,
    spawn: sessionSpawn.start,
    kill: vi.fn<typeof process.kill>(() => true),
  });
  const { invoke, external, contents, dialog, ipcMain } = ipcFixture({
    links: true,
    gemini: geminiFake.key,
    profile: { profile: profileStore, root },
    store,
    templates: templateStore,
    projects: projectStore,
    teams: teamStore,
    schedules: scheduleStore,
    workflows: workflowStore,
    claude: claudeFake.cli,
    codex: codexFake.cli,
    transfer: { agents: store, schedules: scheduleStore, workflows: workflowStore, root },
    sessions: sessionStore,
    sessionRunner,
    settings: {
      settings: settingsStore,
      root,
      version: "0.1.0",
      platform: process.platform,
      claude: claudeFake.cli,
      codex: codexFake.cli,
      gemini: geminiFake.cli,
    },
  });
  registerGuardrailHandlers(
    ipcMain,
    contents as unknown as WebContents,
    store,
    held,
    async () => undefined,
  );
  const knowledgeListeners = new Set<(event: KnowledgeBaseEvent) => void>();
  const emitKnowledgeBaseChanged = (event: KnowledgeBaseEvent) =>
    knowledgeListeners.forEach((callback) => callback(event));
  const listeners = new Set<(event: SessionEvent) => void>();
  const emitSession = (event: SessionEvent) => listeners.forEach((callback) => callback(event));
  const statusListeners = new Set<(id: string) => void>();
  const emitStatusChanged = (id: string) => statusListeners.forEach((callback) => callback(id));
  const openListeners = new Set<(id: string | null) => void>();
  const emitScheduleOpen = (id: string | null) => openListeners.forEach((callback) => callback(id));
  const workflowRunListeners = new Set<(change: WorkflowRunChanged) => void>();
  const emitWorkflowRunChanged = (change: WorkflowRunChanged) =>
    workflowRunListeners.forEach((callback) => callback(change));
  const runListeners = new Set<(id: string) => void>();
  const emitRunsChanged = (id: string) => runListeners.forEach((callback) => callback(id));
  contents.send.mockImplementation((channel, event) => {
    if (channel === "workflows:run-changed") emitWorkflowRunChanged(event);
    if (channel === "sessions:event") emitSession(event);
    if (channel === "schedules:runsChanged") emitRunsChanged(event);
  });
  const profile = {
    get: vi.fn(() => invoke<SavedProfile>("profile:get")),
    save: vi.fn((changes: Profile) => invoke<SavedProfile>("profile:save", changes)),
    storage: vi.fn(() => invoke<StorageUsage>("profile:storage")),
    export: vi.fn(() => invoke<ExportResult>("profile:export")),
  } satisfies ProfileBridge;
  const settings = {
    get: vi.fn(() => invoke<SavedSettings>("settings:get")),
    setGuardrails: vi.fn((rules: import("../src/guardrails/guardrails.js").GuardrailRule[]) =>
      invoke<SavedSettings>("settings:setGuardrails", rules),
    ),
    setTheme: vi.fn((theme: Theme) => invoke<SavedSettings>("settings:setTheme", theme)),
    chooseCliPath: vi.fn((backend: CliBackend) =>
      invoke<SavedSettings>("settings:chooseCliPath", backend),
    ),
    resetCliPath: vi.fn((backend: CliBackend) =>
      invoke<SavedSettings>("settings:resetCliPath", backend),
    ),
    info: vi.fn(() => invoke<SettingsInfo>("settings:info")),
    openDataFolder: vi.fn(() => invoke<void>("settings:openDataFolder")),
    openReleases: vi.fn(() => invoke<void>("settings:openReleases")),
  } satisfies SettingsBridge;
  let shared: SessionShareStatus | null = null;
  const shareListeners = new Set<(status: SessionShareStatus | null) => void>();
  const emitShareChanged = (status: SessionShareStatus | null) => {
    shared = status;
    shareListeners.forEach((listener) => listener(status));
  };
  const share = {
    start: vi.fn<SessionShareBridge["start"]>(async (input) => {
      const session = await sessionStore.get(input.sessionId);
      const status = {
        sessionId: session.id,
        title: session.title,
        port: input.port,
        url: `http://127.0.0.1:${input.port}/s/${"a".repeat(43)}`,
      };
      emitShareChanged(status);
      return { ok: true, value: status };
    }),
    stop: vi.fn<SessionShareBridge["stop"]>(async () => {
      emitShareChanged(null);
      return { ok: true, value: undefined };
    }),
    status: vi.fn<SessionShareBridge["status"]>(async () => ({ ok: true, value: shared })),
    onChanged: vi.fn<SessionShareBridge["onChanged"]>((listener) => {
      shareListeners.add(listener);
      return () => {
        shareListeners.delete(listener);
      };
    }),
  } satisfies SessionShareBridge;
  const sessions = {
    clear: vi.fn(() => invoke<void>("sessions:clear")),
    list: vi.fn(() => invoke<SessionSummary[]>("sessions:list")),
    search: vi.fn((query: string) => invoke<SessionSearchResponse>("sessions:search", query)),
    get: vi.fn((id: string) => invoke<Session>("sessions:get", id)),
    trace: vi.fn<SessionBridge["trace"]>(async () => ({ ok: true, value: null })),
    export: vi.fn<SessionBridge["export"]>(async () => ({ ok: true, value: { canceled: true } })),
    setTags: vi.fn((id: string, tags: string[]) => invoke<Session>("sessions:setTags", id, tags)),
    attachment: vi.fn((id: string, file: string) =>
      invoke<string>("sessions:attachment", id, file),
    ),
    updateMemory: vi.fn((id: string) => invoke<MemoryUpdateResult>("sessions:updateMemory", id)),
    send: vi.fn((id: string | null, input: SessionInput) =>
      invoke<SessionSendResult>("sessions:send", id, input),
    ),
    stop: vi.fn((id: string) => invoke<void>("sessions:stop", id)),
    test: vi.fn((agent: AgentDraft, text: string) =>
      invoke<SessionTestResult>("sessions:test", agent, text),
    ),
    stopTest: vi.fn(() => invoke<void>("sessions:stopTest")),
    onEvent: vi.fn((callback: (event: SessionEvent) => void) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    }),
  } satisfies SessionBridge;
  const codex = {
    models: vi.fn(() =>
      invoke<import("../src/codex-models-fallback.js").CodexModels>("codex:models"),
    ),
    status: vi.fn(() => invoke<CodexStatus>("codex:status")),
    login: vi.fn(() => invoke<void>("codex:login")),
    cancelLogin: vi.fn(() => invoke<void>("codex:cancelLogin")),
    logout: vi.fn(() => invoke<void>("codex:logout")),
    openInstallGuide: vi.fn(() => invoke<void>("codex:openInstallGuide")),
  } satisfies CodexBridge;
  const gemini = {
    status: vi.fn(() => invoke<GeminiStatus>("gemini:status")),
    save: vi.fn((value: string) => invoke<void>("gemini:save", value)),
    remove: vi.fn(() => invoke<void>("gemini:remove")),
    openKeyPage: vi.fn(() => invoke<void>("gemini:openKeyPage")),
    openInstallGuide: vi.fn(() => invoke<void>("gemini:openInstallGuide")),
  } satisfies GeminiBridge;
  const claude = {
    folderLock: vi.fn(() => invoke<{ locked: boolean }>("claude:folderLock")),
    status: vi.fn(() => invoke<ClaudeStatus>("claude:status")),
    login: vi.fn(() => invoke<void>("claude:login")),
    cancelLogin: vi.fn(() => invoke<void>("claude:cancelLogin")),
    saveToken: vi.fn((token: string) => invoke<void>("claude:saveToken", token)),
    removeToken: vi.fn(() => invoke<void>("claude:removeToken")),
    openInstallGuide: vi.fn(() => invoke<void>("claude:openInstallGuide")),
  } satisfies ClaudeBridge;
  const bridge = {
    knowledgeBaseStatus: vi.fn((id: string) =>
      invoke<KnowledgeBaseStatus>("agents:knowledgeBaseStatus", id),
    ),
    checkKnowledgeBase: vi.fn((id: string) =>
      invoke<KnowledgeBaseStatus>("agents:checkKnowledgeBase", id),
    ),
    reindexKnowledgeBase: vi.fn((id: string) =>
      invoke<KnowledgeBaseStatus>("agents:reindexKnowledgeBase", id),
    ),
    onKnowledgeBaseChanged: vi.fn((callback: (event: KnowledgeBaseEvent) => void) => {
      knowledgeListeners.add(callback);
      return () => {
        knowledgeListeners.delete(callback);
      };
    }),
    export: vi.fn((id: string | null) => invoke<AgentExportResult>("agents:export", id)),
    pickImport: vi.fn(() => invoke<PickImportResult>("agents:pickImport")),
    previewImport: vi.fn((text: string) => invoke<ImportPreview>("agents:previewImport", text)),
    import: vi.fn((text: string, choices: ImportChoices) =>
      invoke<AgentImportResult>("agents:import", text, choices),
    ),
    versions: vi.fn((id: string) => invoke<VersionList>("agents:versions", id)),
    version: vi.fn((id: string, file: string) => invoke<VersionDetail>("agents:version", id, file)),
    restore: vi.fn((id: string, file: string) => invoke<SavedAgent>("agents:restore", id, file)),
    list: vi.fn(() => invoke<SavedAgent[]>("agents:list")),
    save: vi.fn((input: AgentInput, apiKey?: string) =>
      invoke<SavedAgent>("agents:save", input, apiKey),
    ),
    delete: vi.fn((id: string) => invoke<void>("agents:delete", id)),
    readMemory: vi.fn((id: string) => invoke<AgentMemory>("agents:readMemory", id)),
    saveMemory: vi.fn((id: string, text: string) => invoke<void>("agents:saveMemory", id, text)),
    addContextFiles: vi.fn((id: string) => invoke<SavedAgent>("agents:addContextFiles", id)),
    removeContextFile: vi.fn((id: string, path: string) =>
      invoke<SavedAgent>("agents:removeContextFile", id, path),
    ),
    chooseKnowledgeBase: vi.fn((id: string) =>
      invoke<SavedAgent>("agents:chooseKnowledgeBase", id),
    ),
    removeKnowledgeBase: vi.fn((id: string) =>
      invoke<SavedAgent>("agents:removeKnowledgeBase", id),
    ),
    knowledgeBaseFiles: vi.fn((id: string) =>
      invoke<KnowledgeBaseListing>("agents:knowledgeBaseFiles", id),
    ),
  } satisfies AgentBridge;
  const projects = {
    list: vi.fn(() => invoke<SavedProject[]>("projects:list")),
    create: vi.fn((input: ProjectInput) => invoke<SavedProject>("projects:create", input)),
    update: vi.fn((id: string, input: ProjectInput) =>
      invoke<SavedProject>("projects:update", id, input),
    ),
    setAgents: vi.fn((id: string, agentIds: string[]) =>
      invoke<SavedProject>("projects:setAgents", id, agentIds),
    ),
    delete: vi.fn((id: string) => invoke<void>("projects:delete", id)),
    addContextFiles: vi.fn((id: string) => invoke<SavedProject>("projects:addContextFiles", id)),
    removeContextFile: vi.fn((id: string, path: string) =>
      invoke<SavedProject>("projects:removeContextFile", id, path),
    ),
  } satisfies ProjectBridge;
  const templates = {
    list: vi.fn(() => invoke<SavedTemplate[]>("templates:list")),
    save: vi.fn((input: TemplateInput, id?: string) =>
      invoke<SavedTemplate>("templates:save", input, id),
    ),
    delete: vi.fn((id: string) => invoke<void>("templates:delete", id)),
  } satisfies TemplateBridge;
  const workflows = {
    list: vi.fn(() => invoke<SavedWorkflow[]>("workflows:list")),
    create: vi.fn((input: WorkflowInput) => invoke<SavedWorkflow>("workflows:create", input)),
    update: vi.fn((id: string, input: WorkflowInput) =>
      invoke<SavedWorkflow>("workflows:update", id, input),
    ),
    delete: vi.fn((id: string) => invoke<void>("workflows:delete", id)),
    run: vi.fn((id: string) => invoke<WorkflowRunResult>("workflows:run", id)),
    continueRun: vi.fn((id: string, runId: string) =>
      invoke<WorkflowControlResult>("workflows:continue", id, runId),
    ),
    stopRun: vi.fn((id: string, runId: string) =>
      invoke<WorkflowControlResult>("workflows:stop", id, runId),
    ),
    listRuns: vi.fn((id: string) => invoke<WorkflowRun[]>("workflows:listRuns", id)),
    onRunChanged: vi.fn((callback: (change: WorkflowRunChanged) => void) => {
      workflowRunListeners.add(callback);
      return () => {
        workflowRunListeners.delete(callback);
      };
    }),
  } satisfies WorkflowBridge;
  const schedules = {
    chooseFolder: vi.fn(() => invoke<string | undefined>("schedules:chooseFolder")),
    keychainAvailable: vi.fn(() => invoke<boolean>("schedules:keychainAvailable")),
    notificationsSupported: vi.fn(async (): Promise<StorageResult<boolean>> => ({
      ok: true,
      value: true,
    })),
    onOpen: vi.fn((callback: (id: string | null) => void) => {
      openListeners.add(callback);
      return () => {
        openListeners.delete(callback);
      };
    }),
    list: vi.fn(() => invoke<ScheduleView[]>("schedules:list")),
    create: vi.fn((input: ScheduleSaveInput) => invoke<ScheduleView>("schedules:create", input)),
    update: vi.fn((id: string, input: ScheduleSaveInput) =>
      invoke<ScheduleView>("schedules:update", id, input),
    ),
    setEnabled: vi.fn((id: string, enabled: boolean) =>
      invoke<ScheduleView>("schedules:setEnabled", id, enabled),
    ),
    delete: vi.fn((id: string) => invoke<void>("schedules:delete", id)),
    listRuns: vi.fn((id: string) => invoke<ScheduleRun[]>("schedules:listRuns", id)),
    runNow: vi.fn((id: string) => invoke<RunNowResult>("schedules:runNow", id)),
    skipNext: vi.fn((id: string, expectedSlot: string) =>
      invoke<SkipNextResult>("schedules:skipNext", id, expectedSlot),
    ),
    status: vi.fn((id: string) => invoke<ScheduleStatus>("schedules:status", id)),
    onStatusChanged: vi.fn((callback: (id: string) => void) => {
      statusListeners.add(callback);
      return () => {
        statusListeners.delete(callback);
      };
    }),
    onRunsChanged: vi.fn((callback: (id: string) => void) => {
      runListeners.add(callback);
      return () => {
        runListeners.delete(callback);
      };
    }),
  } satisfies ScheduleBridge;
  const teams = {
    start: vi.fn((id: string, text: string, projectId?: string) =>
      invoke<SessionSendResult>("teams:start", id, text, projectId),
    ),
    list: vi.fn(() => invoke<SavedTeam[]>("teams:list")),
    create: vi.fn((input: TeamInput) => invoke<SavedTeam>("teams:create", input)),
    update: vi.fn((id: string, input: TeamInput) => invoke<SavedTeam>("teams:update", id, input)),
    delete: vi.fn((id: string) => invoke<void>("teams:delete", id)),
  } satisfies TeamBridge;
  const contextFiles = {
    status: vi.fn((scope: ContextFileScope, id: string) =>
      invoke<ContextFileStatus[]>("contextFiles:status", scope, id),
    ),
  };
  const editor = {
    list: vi.fn((id: string, dir: string) => invoke<EditorListing>("editor:list", id, dir)),
    read: vi.fn((id: string, path: string) => invoke<EditorRead>("editor:read", id, path)),
    write: vi.fn((id: string, path: string, content: string, version: string, force = false) =>
      invoke<EditorWrite>("editor:write", id, path, content, version, force),
    ),
  } satisfies EditorBridge;
  const links = { open: vi.fn((url: string) => invoke<void>("links:open", url)) };
  const guardrails = {
    onHeldChanged: vi.fn((callback: () => void) => {
      heldListeners.add(callback);
      return () => {
        heldListeners.delete(callback);
      };
    }),
    validateRegex: vi.fn((pattern: string) =>
      invoke<string | undefined>("guardrails:validateRegex", pattern),
    ),
    saveAgentRules: vi.fn(
      (id: string, rules: import("../src/guardrails/guardrails.js").GuardrailRule[]) =>
        invoke<import("../src/agents/agent.js").SavedAgent>("guardrails:saveAgentRules", id, rules),
    ),
    listHeld: vi.fn(() =>
      invoke<import("../src/guardrails/held-store.js").HeldItem[]>("guardrails:listHeld"),
    ),
    approve: vi.fn((id: string) =>
      invoke<{ ok: true } | { ok: false; error: string }>("guardrails:approve", id),
    ),
    discard: vi.fn((id: string) => invoke<void>("guardrails:discard", id)),
  };
  const agentTests: import("../src/agent-tests/bridge.js").AgentTestsBridge = {
    list: async (id) => ({ ok: true, value: await store.readTests(id) }),
    save: async (id, cases) => {
      await store.saveTests(id, cases);
      return { ok: true, value: undefined };
    },
    history: async (id) => ({ ok: true, value: await store.readTestRuns(id) }),
    run: async () => ({ ok: false, code: "storage" }),
    status: async () => ({ ok: true, value: null }),
    cancel: async () => ({ ok: true, value: undefined }),
    onProgress: () => () => {},
  };
  const browserAccess: import("../src/bridge.js").BrowserAccessBridge = {
    createLink: async () => ({ ok: false, code: "desktopOnly" }),
    revealPasscode: async () => ({ ok: false, code: "desktopOnly" }),
    get: async () => ({ ok: false, code: "desktopOnly" }),
    set: async () => ({ ok: false, code: "desktopOnly" }),
    newPasscode: async () => ({ ok: false, code: "desktopOnly" }),
    onChanged: () => () => {},
  };
  window.loom = {
    browserAccess,
    agentTests,
    guardrails,
    share,
    links,
    editor,
    profile,
    templates,
    contextFiles,
    settings,
    agents: bridge,
    projects,
    teams,
    workflows,
    schedules,
    claude,
    codex,
    gemini,
    sessions,
  };
  await loadTheme();
  return {
    ...bridge,
    guardrails,
    held,
    emitKnowledgeBaseChanged,
    share,
    emitShareChanged,
    emitWorkflowRunChanged,
    workflows,
    workflowStore,
    emitScheduleOpen,
    emitRunsChanged,
    emitStatusChanged,
    schedules,
    scheduleStore,
    editor,
    profile,
    profileStore,
    templates,
    templateStore,
    contextFiles,
    settings,
    settingsStore,
    sessions,
    sessionStore,
    sessionRunner,
    sessionSpawn,
    emitSession,
    projects,
    projectStore,
    teams,
    teamStore,
    root,
    store,
    keychain,
    gemini,
    geminiFake,
    claude,
    claudeFake,
    codex,
    codexFake,
    external,
    dialog,
  };
}

type SectionName = keyof typeof S.builder.sections;
export function sectionToggle(name: Exclude<SectionName, "identity" | "harness">) {
  return within(
    screen.getByRole("heading", { name: S.builder.sections[name], level: 2 }),
  ).getByRole("button");
}
export async function openSection(user: User, name: Exclude<SectionName, "identity" | "harness">) {
  if (sectionToggle(name).getAttribute("aria-expanded") === "false")
    await user.click(sectionToggle(name));
}
export async function pickBackend(user: User, id: BackendId) {
  await user.selectOptions(select(S.backend.model), BACKENDS[id].models[0].id);
}
export function roleInput() {
  return screen.getByRole("combobox", { name: S.identity.role }) as HTMLInputElement;
}
export function button(name: string) {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}
export function textbox(name: string) {
  return screen.getByRole("textbox", { name }) as HTMLInputElement;
}
export function select(name: string) {
  return screen.getByRole("combobox", { name }) as HTMLSelectElement;
}
export function attachedNames() {
  return within(screen.getByRole("region", { name: S.skills.attached }))
    .queryAllByRole("listitem")
    .map((row) => row.querySelector("strong")?.textContent);
}
export const GREETING = /^Good (morning|afternoon|evening)$/;
type User = ReturnType<typeof userEvent.setup>;
export async function chooseCreate(user: User, name: string) {
  await user.click(button(S.nav.create));
  await user.click(await screen.findByRole("menuitem", { name }));
}
export const navLink = (name: string) =>
  within(within(screen.getAllByRole("complementary")[0]).getByRole("navigation")).getByRole(
    "link",
    { name },
  );
export async function openFromList(user: User, list: string, name: string) {
  await user.click(navLink(list));
  await user.click((await screen.findByRole("heading", { name, level: 3 })).closest("a")!);
}
export async function openProfile(name: string, list: string = S.nav.agents) {
  const user = userEvent.setup();
  render(createElement(App));
  await openFromList(user, list, name);
  await within(screen.getByRole("main")).findByRole("heading", { name, level: 1 });
  return user;
}
