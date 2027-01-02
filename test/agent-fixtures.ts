import { registerWorkflowHandlers } from "../src/workflow-ipc.js";
import { registerProfileHandlers } from "../src/profile-ipc.js";
import { registerTemplateHandlers } from "../src/template-ipc.js";
import { registerSettingsHandlers } from "../src/settings-ipc.js";
import { registerLinksHandlers } from "../src/links-ipc.js";
import { registerContextFilesHandlers } from "../src/context-files-ipc.js";
import type { SessionFileStore } from "../src/session-files.js";
import { sessionInput } from "../src/sessions/session.js";
import { registerSessionHandlers } from "../src/session-ipc.js";
import fs from "node:fs/promises";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from "electron";
import { vi } from "vitest";
import {
  agentDraft,
  createAgentDraft,
  type Agent,
  type AgentDraft,
  type SavedAgent,
} from "../src/agents/agent.js";
import type { StorageResult } from "../src/storage-result.js";
import { registerAgentHandlers } from "../src/agent-ipc.js";
import { registerAgentTransferHandlers } from "../src/agent-transfer-ipc.js";
import { registerProjectHandlers } from "../src/project-ipc.js";
import { registerEditorHandlers } from "../src/project-editor-ipc.js";
import { ProjectEditorStore } from "../src/project-editor.js";
import { registerScheduleHandlers } from "../src/schedule-ipc.js";
import { registerTeamHandlers, registerTeamRunHandler } from "../src/team-ipc.js";
import { registerCodexHandlers } from "../src/codex-ipc.js";
import type { GeminiKey } from "../src/gemini-key.js";
import { registerGeminiHandlers } from "../src/gemini-ipc.js";
import { registerClaudeHandlers } from "../src/claude-ipc.js";
import { NEW_AGENT_ROUTE } from "../ui/src/lib/hash-router";
import type { Keychain } from "../src/keychain.js";

export function identity(value: Partial<AgentDraft["identity"]> = {}): AgentDraft["identity"] {
  return { ...createAgentDraft().identity, ...value };
}

export function draft(name = "Ada"): AgentDraft {
  const value = createAgentDraft();
  value.identity = identity({ name, role: "Code helper" });
  return value;
}

export function savedAgent(overrides: Partial<SavedAgent> = {}): SavedAgent {
  return {
    ...draft(),
    id: "ada",
    createdAt: "2026-01-01T00:00:00.000Z",
    hasApiKey: false,
    contextFiles: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
    folder: "agents/ada",
    ...overrides,
  };
}

export function unsupportedAgent(): SavedAgent {
  return savedAgent({
    id: "api",
    identity: identity({ name: "API" }),
    backend: { id: "gpt", model: "gpt-4.1" },
  });
}

export function agentInput(agent: Agent): Agent {
  return {
    ...agentDraft(agent),
    id: agent.id,
    createdAt: agent.createdAt,
    hasApiKey: agent.hasApiKey,
  };
}

export const files = [
  "identity.json",
  "backend.json",
  "harness.md",
  "skills.json",
  "tools.json",
  "memory/config.json",
  "agent.json",
];
export async function readJson(root: string, id: string, file: string) {
  return JSON.parse(await fs.readFile(join(root, "agents", id, file), "utf8"));
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export function fakeKeychain() {
  const secrets = new Map<string, string>();
  return {
    available: vi.fn(async () => true),
    get: vi.fn(async (id: string) => secrets.get(id)),
    set: vi.fn(async (id: string, secret: string) => {
      secrets.set(id, secret);
    }),
    delete: vi.fn(async (id: string) => {
      secrets.delete(id);
    }),
  } satisfies Keychain;
}

export function ipcFixture({
  knowledge,
  store,
  transfer,
  projects,
  templates,
  teams,
  workflows,
  workflowRunner,
  schedules,
  scheduler,
  claude,
  codex,
  gemini,
  sessions,
  sessionRunner,
  settings,
  profile,
  links,
}: {
  transfer?: Omit<Parameters<typeof registerAgentTransferHandlers>[2], "window" | "dialog">;
  links?: boolean;
  profile?: Omit<Parameters<typeof registerProfileHandlers>[2], "window" | "dialog">;
  settings?: Omit<Parameters<typeof registerSettingsHandlers>[2], "shell" | "window" | "dialog">;
  sessions?: Parameters<typeof registerSessionHandlers>[2];
  sessionRunner?: Parameters<typeof registerSessionHandlers>[3];
  store?: Parameters<typeof registerAgentHandlers>[2];
  knowledge?: Parameters<typeof registerAgentHandlers>[4];
  projects?: Parameters<typeof registerProjectHandlers>[2];
  templates?: Parameters<typeof registerTemplateHandlers>[2];
  workflowRunner?: Parameters<typeof registerWorkflowHandlers>[3];
  workflows?: Parameters<typeof registerWorkflowHandlers>[2];
  schedules?: Parameters<typeof registerScheduleHandlers>[2];
  scheduler?: Parameters<typeof registerScheduleHandlers>[3];
  teams?: Parameters<typeof registerTeamHandlers>[2];
  claude?: Parameters<typeof registerClaudeHandlers>[2];
  gemini?: GeminiKey;
  codex?: Parameters<typeof registerCodexHandlers>[2];
} = {}) {
  const page = "file:///test-app/ui/index.html";
  const frame = { url: page + NEW_AGENT_ROUTE };
  const contents = { send: vi.fn(), isDestroyed: vi.fn(() => false), mainFrame: frame };
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: vi.fn((channel, handler) => {
      handlers.set(channel, handler);
    }),
  };
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
  }) as unknown as BrowserWindow;
  const dialog = {
    showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: "" })),
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
  };
  if (store)
    registerAgentHandlers(
      ipcMain,
      contents as unknown as WebContents,
      store,
      { window, dialog },
      knowledge,
    );
  if (transfer)
    registerAgentTransferHandlers(ipcMain, contents as unknown as WebContents, {
      ...transfer,
      window,
      dialog,
    });
  if (projects)
    registerProjectHandlers(ipcMain, contents as unknown as WebContents, projects, {
      window,
      dialog,
    });
  if (projects)
    registerEditorHandlers(
      ipcMain,
      contents as unknown as WebContents,
      new ProjectEditorStore(projects),
    );
  if (store || projects)
    registerContextFilesHandlers(ipcMain, contents as unknown as WebContents, {
      agent: store,
      project: projects,
    });
  if (templates) registerTemplateHandlers(ipcMain, contents as unknown as WebContents, templates);
  if (workflows)
    registerWorkflowHandlers(
      ipcMain,
      contents as unknown as WebContents,
      workflows,
      workflowRunner ?? {
        run: async () => ({ ok: false, reason: "notRunning" }),
        continue: async () => ({ ok: false, reason: "notRunning" }),
        stopRun: async () => ({ ok: false, reason: "notRunning" }),
      },
    );
  if (schedules)
    registerScheduleHandlers(
      ipcMain,
      contents as unknown as WebContents,
      schedules,
      scheduler ?? {
        runNow: async () => ({ ok: false, reason: "notRunning" }),
        skipNext: async () => ({ ok: false, reason: "noUpcomingSlot" }),
        status: async () => ({ running: false }),
      },
      undefined,
      { window, dialog },
    );
  if (teams) registerTeamHandlers(ipcMain, contents as unknown as WebContents, teams);
  if (teams && store && sessionRunner)
    registerTeamRunHandler(
      ipcMain,
      contents as unknown as WebContents,
      teams,
      store,
      sessionRunner,
      (channel, payload) => contents.send(channel, payload),
    );
  if (sessions && sessionRunner)
    registerSessionHandlers(ipcMain, contents as unknown as WebContents, sessions, sessionRunner);
  const external = {
    openPath: vi.fn(async (_path: string) => ""),
    openExternal: vi.fn(async (_url: string) => {}),
  };
  if (links) registerLinksHandlers(ipcMain, contents as unknown as WebContents, external);
  if (claude) registerClaudeHandlers(ipcMain, contents as unknown as WebContents, claude, external);
  if (codex) registerCodexHandlers(ipcMain, contents as unknown as WebContents, codex, external);
  if (gemini) registerGeminiHandlers(ipcMain, contents as unknown as WebContents, gemini, external);
  if (profile)
    registerProfileHandlers(ipcMain, contents as unknown as WebContents, {
      ...profile,
      window,
      dialog,
    });
  if (settings)
    registerSettingsHandlers(ipcMain, contents as unknown as WebContents, {
      ...settings,
      shell: external,
      window,
      dialog,
    });
  const invoke = async <T = unknown>(
    channel: string,
    ...args: unknown[]
  ): Promise<StorageResult<T>> =>
    handlers.get(channel)!(event, ...args) as Promise<StorageResult<T>>;
  return { page, frame, contents, event, handlers, ipcMain, invoke, external, window, dialog };
}

export function fakeSessionRunner(sessions?: Pick<SessionFileStore, "create">) {
  return {
    stop: vi.fn(),
    busy: vi.fn(() => false),
    updateMemory: vi.fn<Parameters<typeof registerSessionHandlers>[3]["updateMemory"]>(
      async (id) => {
        sessionInput({ agentId: id, text: "Memory" });
        return { outcome: "nothing" };
      },
    ),
    test: vi.fn<Parameters<typeof registerSessionHandlers>[3]["test"]>(async () => ({
      text: "Test reply",
      prompt: "Instructions",
    })),
    stopTest: vi.fn(async () => {}),
    send: vi.fn<Parameters<typeof registerSessionHandlers>[3]["send"]>(async (_id, input, emit) => {
      const session = sessions
        ? await sessions.create({
            ...sessionInput(input),
            agentName: "Ada",
            agentBackend: "claude",
          })
        : { id: "session" };
      emit({ sessionId: session.id, type: "started" });
      return { sessionId: session.id };
    }),
  };
}
